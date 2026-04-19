const fs = require("fs");
const path = require("path");

const rootDir = process.cwd();
const inputPath = path.join(rootDir, "selector-input.md");
const outputPath = path.join(rootDir, "selector-output.md");
const featuresDir = path.join(rootDir, "tests");
const INPUT_TEMPLATE = `## HTML Element
<button class="date_suggestion btn btn-block btn-primary mb-2">April 8 2026</button>

## Description (Optional)
Click first data row if present. If no row exists, skip.
`;

function readFileSafe(filePath) {
  if (!fs.existsSync(filePath)) return "";
  return fs.readFileSync(filePath, "utf8");
}

function escapeRegex(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeHeading(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

function parseSections(markdown) {
  const lines = String(markdown || "").split(/\r?\n/);
  const sections = [];
  let current = null;
  for (const line of lines) {
    const headingMatch = line.match(/^##\s+(.+?)\s*$/);
    if (headingMatch) {
      if (current) sections.push(current);
      current = { title: headingMatch[1], body: [] };
      continue;
    }
    if (current) current.body.push(line);
  }
  if (current) sections.push(current);
  return sections;
}

function headingLooksLike(actualHeading, aliases) {
  const actual = normalizeHeading(actualHeading);
  if (!actual) return false;
  return aliases.some((alias) => {
    const expected = normalizeHeading(alias);
    if (!expected) return false;
    return actual === expected || actual.includes(expected) || expected.includes(actual);
  });
}

function getSection(markdown, aliases) {
  const list = Array.isArray(aliases) ? aliases : [aliases];
  const sections = parseSections(markdown);
  const found = sections.find((section) => headingLooksLike(section.title, list));
  return found ? found.body.join("\n").trim() : "";
}

function parseAttrs(attrsSource) {
  const attrs = {};
  const attrRegex = /([:\w-]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = attrRegex.exec(attrsSource || "")) !== null) {
    const key = m[1];
    const value = m[3] ?? m[4] ?? m[5];
    attrs[key] = value === undefined ? true : value;
  }
  return attrs;
}

function getTopLayerSelector(html) {
  const raw = String(html || "").trim();
  const hasViewerContainerId = /id\s*=\s*["']viewerContainer["']/i.test(raw);
  if (hasViewerContainerId) {
    return "css=#viewerContainer:visible";
  }
  const hasViewerId = /id\s*=\s*["']viewer["']/i.test(raw);
  const hasPdfViewerClass = /class\s*=\s*["'][^"']*\bpdfViewer\b[^"']*["']/i.test(raw);
  if (hasViewerId && hasPdfViewerClass) {
    return "css=#viewer.pdfViewer:visible";
  }
  const hasLoadedPdfPage = /class\s*=\s*["'][^"']*\bpage\b[^"']*["'][^>]*\bdata-loaded\s*=\s*["']true["']/i.test(raw);
  if (hasLoadedPdfPage) {
    return "css=.page[data-loaded=\"true\"]:visible";
  }
  const hasAnnotationLayer = /class\s*=\s*["'][^"']*\bannotationLayer\b[^"']*["']/i.test(raw);
  if (hasAnnotationLayer) {
    return "css=.annotationLayer:visible";
  }
  const openTagMatch = raw.match(/<([a-zA-Z][\w-]*)([^>]*)>/);
  if (!openTagMatch) return "";
  const tag = String(openTagMatch[1] || "div").toLowerCase();
  const attrs = parseAttrs(openTagMatch[2] || "");
  if (attrs.id && attrs.id !== true) {
    return `css=#${cssEscape(attrs.id)}`;
  }
  const classSelector = buildClassSelector(attrs.class);
  if (classSelector) {
    return `css=${tag}${classSelector}:visible`;
  }
  if (attrs["data-page-number"] && attrs["data-page-number"] !== true) {
    return `css=${tag}[data-page-number="${quoteAttr(attrs["data-page-number"])}"]`;
  }
  return "";
}

function parseElementHtml(html) {
  const raw = String(html || "").trim();
  const hasTypeaheadMenu = /class\s*=\s*["'][^"']*\btt-menu\b[^"']*["']/i.test(raw);
  const hasTypeaheadSuggestions = /class\s*=\s*["'][^"']*\btt-suggestion\b[^"']*["']/i.test(raw);
  const normalizeText = (value) =>
    String(value || "")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const openTagMatch = raw.match(/<([a-zA-Z][\w-]*)([^>]*)>/);
  if (!openTagMatch) {
    return { tag: "div", attrs: {}, text: "", childRow: null, hasNoRecordsRow: false };
  }
  const tag = openTagMatch[1];
  const attrsSource = openTagMatch[2] || "";
  const attrs = parseAttrs(attrsSource);
  let finalTag = tag;
  let finalAttrs = attrs;
  let finalText = "";
  let containerTag = "";
  let containerAttrs = {};
  const actionableMatch = raw.match(/<(button|a|input|textarea|select)\b([^>]*)>([\s\S]*?)<\/\1>/i);
  const topTagLower = tag.toLowerCase();
  const isTopLevelActionable = ["button", "a", "input", "textarea", "select"].includes(topTagLower);
  const parentCanWrapActionable = !isTopLevelActionable && !["table", "tbody", "thead", "tr"].includes(topTagLower);
  const shouldKeepContainerAsPrimary = hasTypeaheadMenu && hasTypeaheadSuggestions;
  if (actionableMatch && parentCanWrapActionable && !shouldKeepContainerAsPrimary) {
    finalTag = actionableMatch[1].toLowerCase();
    finalAttrs = parseAttrs(actionableMatch[2] || "");
    finalText = normalizeText(actionableMatch[3] || "");
    containerTag = tag.toLowerCase();
    containerAttrs = attrs;
  }
  let childRow = null;
  const trMatches = [...raw.matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi)];
  let pickedRow = null;
  for (const match of trMatches) {
    const rowAttrs = parseAttrs(match[1] || "");
    const classes = String(rowAttrs.class || "")
      .split(/\s+/)
      .map((c) => c.trim())
      .filter(Boolean);
    if (classes.includes("no-records-found")) {
      pickedRow = match;
      break;
    }
  }
  if (!pickedRow && trMatches.length) {
    pickedRow = trMatches[0];
  }
  if (pickedRow) {
    const rowAttrs = parseAttrs(pickedRow[1] || "");
    const rowText = normalizeText(pickedRow[2] || "");
    childRow = { tag: "tr", attrs: rowAttrs, text: rowText };
  }
  const text = normalizeText(raw);
  if (!finalText) {
    finalText = text;
  }
  const hasNoRecordsRow = /<tr\b[^>]*class\s*=\s*["'][^"']*\bno-records-found\b[^"']*["'][^>]*>/i.test(raw);
  return {
    tag: finalTag,
    attrs: finalAttrs,
    text: finalText,
    childRow,
    hasNoRecordsRow,
    hasTypeaheadMenu,
    hasTypeaheadSuggestions,
    rawHtml: raw,
    containerTag,
    containerAttrs
  };
}

function cssEscape(value) {
  return String(value || "").replace(/([ !"#$%&'()*+,./:;<=>?@[\\\]^`{|}~])/g, "\\$1");
}

function quoteAttr(value) {
  return String(value || "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function isLikelyTemplatedValue(value) {
  const v = String(value || "");
  return v.includes("{") || v.includes("}") || v.includes("~");
}

function listFeatureSpecFiles(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFeatureSpecFiles(fullPath));
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".spec.js")) {
      files.push(fullPath);
    }
  }
  return files;
}

function normalizeSelectorPattern(selector) {
  return String(selector || "")
    .replace(/:has-text\((["'`]).*?\1\)/g, ":has-text(*)")
    .replace(/nth-child\(\d+\)/g, "nth-child(*)")
    .replace(/\[data-[\w-]+=(["']).*?\1\]/g, "[data-*=*]")
    .replace(/\s+/g, " ")
    .trim();
}

function buildLearnedSelectorModel(dirPath) {
  const exactCounts = new Map();
  const patternCounts = new Map();
  const selectorRegex = /h\.(?:click|waitForElementVisible|waitForElementPresent|type)\(page,\s*([`'"])(.*?)\1/g;

  const files = listFeatureSpecFiles(dirPath);
  for (const filePath of files) {
    const content = readFileSafe(filePath);
    let match;
    while ((match = selectorRegex.exec(content)) !== null) {
      const rawSelector = String(match[2] || "").trim();
      if (!rawSelector) continue;
      if (!/^(css=|id=|xpath=|linkText=|\/\/)/.test(rawSelector)) continue;
      if (rawSelector.includes("${")) continue;

      exactCounts.set(rawSelector, (exactCounts.get(rawSelector) || 0) + 1);
      const pattern = normalizeSelectorPattern(rawSelector);
      patternCounts.set(pattern, (patternCounts.get(pattern) || 0) + 1);
    }
  }

  return { exactCounts, patternCounts };
}

function platformSelectorScore(selector, learnedModel) {
  const s = String(selector || "");
  let score = 0;
  const exactCount = learnedModel?.exactCounts?.get(s) || 0;
  const patternCount = learnedModel?.patternCounts?.get(normalizeSelectorPattern(s)) || 0;
  if (exactCount > 0) score += 180 + Math.min(exactCount, 10) * 8;
  if (patternCount > 0) score += 80 + Math.min(patternCount, 20) * 4;
  if (/^css=#/.test(s)) score += 90;
  if (/tbody\s*>\s*tr:not\(\.no-records-found\):first-child/.test(s)) score += 120;
  if (/\.tt-menu:visible\s+\.tt-suggestion\.tt-selectable:first-of-type/.test(s)) score += 115;
  if (/button:has-text\("Close"\):visible/.test(s)) score += 110;
  if (/button\[data-dismiss="modal"\]:visible/.test(s)) score += 100;
  if (/button\[data-link=/.test(s)) score += 85;
  if (/\.tt-suggestion:nth-child\(1\)/.test(s)) score += 90;
  if (/:visible/.test(s)) score += 25;
  if (/button:has-text\(/.test(s)) score += 30;
  if (/input\.form-control:visible/.test(s)) score += 70;
  if (/^xpath=.*contains\(normalize-space/.test(s)) score += 95;
  if (/section:not\(\[style\*="display: none"\]\)/.test(s)) score -= 15;
  return score;
}

function toBacktickLiteral(value) {
  return `\`${String(value || "").replace(/`/g, "\\`")}\``;
}

function buildClassSelector(classValue) {
  const classes = String(classValue || "")
    .split(/\s+/)
    .map((name) => name.trim())
    .filter(Boolean)
    .filter((name) => !["active", "show", "open", "focus"].includes(name))
    .slice(0, 6);
  if (!classes.length) return "";
  return classes.map((name) => `.${cssEscape(name)}`).join("");
}

function isShortText(text) {
  const value = String(text || "").trim();
  if (!value) return false;
  if (value.length > 60) return false;
  return value.split(/\s+/).length <= 10;
}

function extractStableTextSnippet(text) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  if (!value) return "";
  const sentence = value.split(/[.!?]/).map((part) => part.trim()).find(Boolean) || value;
  const compact = sentence.replace(/\s+/g, " ").trim();
  if (!compact) return "";
  return compact.length <= 80 ? compact : compact.slice(0, 80).trim();
}

function isGenericActionLabel(text) {
  const value = String(text || "").trim().toLowerCase();
  return ["next", "save", "submit", "ok", "close", "continue", "done"].includes(value);
}

function extractDataLinkActionToken(value) {
  const raw = String(value || "");
  const match = raw.match(/~([a-zA-Z0-9_.-]+)/);
  return match ? match[1] : "";
}

function buildSelectors(parsed, learnedModel) {
  const candidates = [];
  const seen = new Set();
  const addCandidate = (selector, rank, reason) => {
    const key = String(selector || "").trim();
    if (!key || seen.has(key)) return;
    seen.add(key);
    candidates.push({ selector: key, rank, reason, platformScore: platformSelectorScore(key, learnedModel) });
  };
  const { tag, attrs, text, childRow, hasNoRecordsRow, hasTypeaheadMenu, hasTypeaheadSuggestions, rawHtml, containerTag, containerAttrs } = parsed;
  const isTableEmptyStateSnippet = (tag === "tbody" || tag === "table") && hasNoRecordsRow;
  const headingLikeTag = ["h1", "h2", "h3", "h4", "h5", "h6", "p"].includes(String(tag || "").toLowerCase());
  const stableTextSnippet = extractStableTextSnippet(text);
  if (hasTypeaheadMenu && hasTypeaheadSuggestions) {
    addCandidate(
      "css=.tt-menu:visible .tt-suggestion.tt-selectable:first-of-type",
      1,
      "Targets the first selectable option in the visible typeahead dropdown."
    );
    addCandidate(
      "css=.tt-menu:visible .tt-suggestion:first-of-type",
      1,
      "Targets the first option in the visible typeahead dropdown."
    );
    const firstSuggestionMatch = String(rawHtml || "").match(
      /<div\b[^>]*class\s*=\s*["'][^"']*\btt-suggestion\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i
    );
    const firstSuggestionText = firstSuggestionMatch
      ? String(firstSuggestionMatch[1] || "")
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ")
          .trim()
      : "";
    if (isShortText(firstSuggestionText)) {
      addCandidate(
        `css=.tt-menu:visible .tt-suggestion:has-text("${quoteAttr(firstSuggestionText)}"):first-of-type`,
        2,
        "Matches the first visible typeahead suggestion by text."
      );
    }
  }
  if ((tag === "tbody" || tag === "table") && childRow) {
    const childClassSelector = buildClassSelector(childRow.attrs.class);
    if (hasNoRecordsRow || String(childRow.attrs.class || "").split(/\s+/).includes("no-records-found")) {
      if (tag === "table" && attrs.id) {
        addCandidate(
          `css=#${cssEscape(attrs.id)} tr.no-records-found`,
          1,
          "Scoped to the table id and targets the canonical empty-state row."
        );
      }
      addCandidate(
        "css=tr.no-records-found",
        1,
        "Targets the canonical empty-state row directly and avoids broad text matching."
      );
    }
    if (childClassSelector) {
      addCandidate(
        `css=${tag} tr${childClassSelector}`,
        2,
        "Row-level class selector is more precise than matching the entire tbody text."
      );
    }
    if (isShortText(childRow.text)) {
      addCandidate(
        `css=tr${childClassSelector || ""}:has-text("${quoteAttr(childRow.text)}")`,
        3,
        "Combines row targeting with text for readability when class-only matching is insufficient."
      );
    }
  }
  if (attrs.id) {
    const idRank = isTableEmptyStateSnippet ? 2 : 0;
    addCandidate(
      `css=#${cssEscape(attrs.id)}`,
      idRank,
      isTableEmptyStateSnippet
        ? "Useful table container selector, but row selector is preferred for empty-state assertions."
        : "Unique id is usually the most stable selector."
    );
  }

  if (tag === "label") {
    const radioMatch = String(rawHtml || "").match(/<input\b([^>]*)>/i);
    if (radioMatch) {
      const radioAttrs = parseAttrs(radioMatch[1] || "");
      const radioType = String(radioAttrs.type || "").toLowerCase();
      if (radioType === "radio" || radioAttrs.name || radioAttrs.value) {
        const hasParts = [];
        if (radioAttrs.name && radioAttrs.name !== true) {
          hasParts.push(`[name="${quoteAttr(radioAttrs.name)}"]`);
        }
        if (radioAttrs.value && radioAttrs.value !== true) {
          hasParts.push(`[value="${quoteAttr(radioAttrs.value)}"]`);
        }
        if (hasParts.length) {
          addCandidate(
            `css=label:has(input${hasParts.join("")}):visible`,
            1,
            "Label scoped by child radio attributes is usually more click-reliable than templated data-link selectors."
          );
          if (isShortText(text)) {
            addCandidate(
              `css=label:has(input${hasParts.join("")}):has-text("${quoteAttr(text)}"):visible`,
              1,
              "Combines radio identity and visible label text for precise click targeting."
            );
          }
        }
      }
    }
  }

  const dataAttrs = ["data-testid", "data-test", "data-qa", "data-link", "data-type_id", "data-tab"];
  for (const attr of dataAttrs) {
    if (attrs[attr] === undefined) continue;
    const rankBase =
      attr === "data-link" && isLikelyTemplatedValue(attrs[attr])
        ? 4
        : 2;
    const reason =
      rankBase === 2
        ? `Stable data attribute (${attr}) often survives UI layout changes.`
        : isLikelyTemplatedValue(attrs[attr])
          ? `Data attribute (${attr}) appears templated/dynamic, so this is a lower-confidence fallback.`
          : `Data attribute (${attr}) may vary by state, so this is a lower-confidence fallback.`;
    if (attrs[attr] === true) {
      addCandidate(`css=${tag}[${attr}]`, rankBase, reason);
    } else {
      addCandidate(`css=${tag}[${attr}="${quoteAttr(attrs[attr])}"]`, rankBase, reason);
      if (attr === "data-link") {
        const actionToken = extractDataLinkActionToken(attrs[attr]);
        if (actionToken) {
          const normalizedActionToken = String(actionToken).toLowerCase();
          const isGenericNavAction = tag === "a" && normalizedActionToken === "main_menu_nav";
          const actionRank = isGenericNavAction ? 2 : 0;
          const actionReason = isGenericNavAction
            ? "Generic menu action token can match multiple nav links; prefer id/text scoped selectors first."
            : "Targets the specific action token inside data-link, which is usually the most reliable click target.";
          addCandidate(
            `css=${tag}[data-link*="~${quoteAttr(actionToken)}"]:visible`,
            actionRank,
            actionReason
          );
        }
      }
    }
  }
  const genericDataAttrs = Object.keys(attrs)
    .filter((attr) => attr.startsWith("data-") && !dataAttrs.includes(attr))
    .sort();
  for (const attr of genericDataAttrs) {
    if (attrs[attr] === undefined || attrs[attr] === true) continue;
    const genericDataRank = tag === "tr" ? 1 : (tag === "button" || tag === "a") ? 1 : 2;
    addCandidate(
      `css=${tag}[${attr}="${quoteAttr(attrs[attr])}"]`,
      genericDataRank,
      `Data attribute (${attr}) gives a stable row-level selector.`
    );
  }

  if (tag === "tr") {
    const hasConcreteDataIndex = attrs["data-index"] !== undefined && attrs["data-index"] !== true;
    if (hasConcreteDataIndex) {
      addCandidate(
        `css=tr[data-index="${quoteAttr(attrs["data-index"])}"] > td:first-child`,
        0,
        "Clicks the first cell in the specific data row, which is typically the actionable hit target."
      );
      addCandidate(
        `css=tr[data-index="${quoteAttr(attrs["data-index"])}"]`,
        1,
        "Targets the exact active row by data-index."
      );
    }
    addCandidate(
      "css=tbody > tr:first-child > td:first-child",
      hasConcreteDataIndex ? 2 : 0,
      "Clicks the first cell of the first table row, which is usually the actionable hit target."
    );
    addCandidate(
      "css=tbody > tr:first-child",
      hasConcreteDataIndex ? 3 : 1,
      "Targets the first table row."
    );
  }

  const classSelector = buildClassSelector(attrs.class);
  const containerClassSelector = buildClassSelector(containerAttrs.class);
  const classList = String(attrs.class || "")
    .split(/\s+/)
    .map((c) => c.trim().toLowerCase())
    .filter(Boolean);
  const ariaLabel = String(attrs["aria-label"] || "").trim().toLowerCase();
  const textLower = String(text || "").trim().toLowerCase();
  const hasCloseClass = classList.includes("close");
  const hasDismissModal = attrs["data-dismiss"] === "modal";
  const hasAriaClose = ariaLabel === "close";
  const isModalCloseButton =
    tag === "button" && (hasCloseClass || hasDismissModal || hasAriaClose);
  if (isModalCloseButton) {
    if (textLower === "close" || textLower.endsWith(" close")) {
      addCandidate(
        `css=button:has-text("Close"):visible`,
        1,
        'Targets the visible button label "Close" directly.'
      );
    }
    if (hasCloseClass && hasDismissModal) {
      addCandidate(
        `css=button.close[data-dismiss="modal"]:visible`,
        1,
        "Targets the visible modal close button using stable close-specific attributes."
      );
    }
    if (hasAriaClose) {
      addCandidate(
        `css=button[aria-label="Close"]:visible`,
        1,
        "Targets the visible close control by aria-label when the x glyph text is inconsistent."
      );
    }
    if (hasDismissModal) {
      addCandidate(
        `css=button[data-dismiss="modal"]:visible`,
        textLower.includes("close") ? 1 : 2,
        "Targets a visible modal-dismiss action button."
      );
    }
  }
  if ((tag === "button" || tag === "a") && containerTag && containerClassSelector && isShortText(text)) {
    addCandidate(
      `css=${containerTag}${containerClassSelector} ${tag}:has-text("${quoteAttr(text)}"):visible`,
      1,
      "Scoped to the container and targets the visible action button by text."
    );
  }
  if ((tag === "button" || tag === "a") && containerTag && containerAttrs.id && isShortText(text)) {
    addCandidate(
      `css=#${cssEscape(containerAttrs.id)} ${tag}:has-text("${quoteAttr(text)}"):visible`,
      1,
      "Scoped to container id and targets the visible action button by text."
    );
  }
  if ((tag === "button" || tag === "a") && isShortText(text)) {
    const isGlyphOnlyText = /^[\s\u00d7xX]+$/.test(String(text || "").trim());
    const isGenericLabel = isGenericActionLabel(text);
    addCandidate(
      `css=${tag}:has-text("${quoteAttr(text)}"):visible`,
      isGlyphOnlyText ? 3 : isGenericLabel ? 2 : 1,
      isGlyphOnlyText
        ? "Glyph-only button text can vary by rendering; prefer class/aria based selectors first."
        : isGenericLabel
          ? "Generic button text can match multiple controls; prefer data-link or scoped selectors first."
        : "Readable selector for visible action button/link."
    );
  }
  if (classSelector) {
    if (tag === "input" || tag === "textarea" || tag === "select" || tag === "button") {
      addCandidate(
        `css=${tag}${classSelector}:visible`,
        1,
        "Targets the currently visible control instance and avoids hidden duplicates."
      );
      addCandidate(
        `css=section:not([style*="display: none"]) ${tag}${classSelector}`,
        2,
        "Scoped to the currently visible section to avoid matching hidden/repeated controls."
      );
    }
    addCandidate(`css=${tag}${classSelector}`, 3, "Stable class combination when id/data attributes are unavailable.");
  }

  if (headingLikeTag && stableTextSnippet) {
    addCandidate(
      `xpath=//*[self::h1 or self::h2 or self::h3 or self::h4 or self::h5 or self::h6 or self::p or self::div or self::span][contains(normalize-space(.), "${quoteAttr(stableTextSnippet)}")]`,
      0,
      "Tag-agnostic text selector for confirmation messages when final render tag can vary."
    );
    addCandidate(
      `css=${tag}:has-text("${quoteAttr(stableTextSnippet)}"):visible`,
      1,
      "Visible heading/message selector using stable text snippet."
    );
    addCandidate(
      `css=${tag}:has-text("${quoteAttr(stableTextSnippet)}")`,
      2,
      "Heading/message selector using stable text snippet."
    );
  }

  if (isShortText(text)) {
    const textRank = tag === "button" || tag === "a" ? 2 : 4;
    addCandidate(
      `css=${tag}:has-text("${quoteAttr(text)}")`,
      textRank,
      "Text-based selector; readable but can change with copy updates."
    );
  }

  if (!candidates.length) {
    addCandidate(`css=${tag}`, 5, "Generic fallback selector; least specific.");
  }

  candidates.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.platformScore !== b.platformScore) return b.platformScore - a.platformScore;
    return a.selector.localeCompare(b.selector);
  });
  return candidates;
}

function inferIntent(description) {
  const text = String(description || "").toLowerCase();
  const normalizedCompact = text.replace(/[^a-z0-9]+/g, "");
  const quotedMatch = String(description || "").match(/"([^"]+)"|'([^']+)'/);
  const inferredValue = quotedMatch ? quotedMatch[1] || quotedMatch[2] : "";
  const hasWaitWord = /\bwait\b|\bverify\b|\bassert\b|\bcheck\b/.test(text);
  const hasVisibleWord = /\bvisible\b|\bview\b|\bshown\b|\bdisplay(ed)?\b/.test(text);
  const hasActionWord = /\bclick\b|\btap\b|\bselect\b|\bchoose\b|\bpress\b/.test(text);
  const hasTypeWord = /\btype\b|\benter\b|\binput\b|\bfill\b|\bset\b/.test(text);
  return {
    wantsFirstRow:
      /\b(first|top)\s+(row|item|element)\b/.test(text) ||
      /\bclick\b.*\b(first|top)\b/.test(text),
    wantsSkipOnEmpty:
      /\bif\b.*\b(no rows?|no records?|empty)\b/.test(text) ||
      /\bskip\b.*\b(no rows?|no records?|empty)\b/.test(text),
    wantsTypeAction: hasTypeWord,
    wantsWaitOnly:
      (
        /\bview only\b/.test(text) ||
        /\bwait for\b/.test(text) ||
        /\bwait until\b/.test(text) ||
        normalizedCompact.includes("waitforelementvisible") ||
        hasWaitWord
      ) &&
      hasVisibleWord &&
      !hasActionWord &&
      !hasTypeWord,
    inferredTypeValue: inferredValue
  };
}

function main() {
  if (!fs.existsSync(inputPath)) {
    fs.writeFileSync(inputPath, INPUT_TEMPLATE, "utf8");
    throw new Error("selector-input.md not found. Created a template. Fill it and run again.");
  }

  const markdown = readFileSafe(inputPath);
  const htmlSection = getSection(markdown, ["HTML Element", "Element HTML", "HTML"]);
  const description = getSection(markdown, ["Description (Optional)", "Description", "Intent"]);
  const html = htmlSection || markdown.trim();
  if (!html || !html.includes("<")) {
    throw new Error("No HTML element found in selector-input.md. Paste the element under ## HTML Element.");
  }

  const parsed = parseElementHtml(html);
  const learnedModel = buildLearnedSelectorModel(featuresDir);
  const selectors = buildSelectors(parsed, learnedModel);
  const intent = inferIntent(description);
  if (String(parsed.tag || "").toLowerCase() === "label" && !intent.wantsWaitOnly) {
    const labelText = String(parsed.text || "").replace(/\s+/g, " ").trim();
    const inputValueMatch = String(parsed.rawHtml || "").match(/<input\b[^>]*\bvalue\s*=\s*["']([^"']+)["'][^>]*>/i);
    const inputNameMatch = String(parsed.rawHtml || "").match(/<input\b[^>]*\bname\s*=\s*["']([^"']+)["'][^>]*>/i);
    const inputTypeMatch = String(parsed.rawHtml || "").match(/<input\b[^>]*\btype\s*=\s*["']([^"']+)["'][^>]*>/i);
    const typePart = inputTypeMatch ? `[type="${quoteAttr(inputTypeMatch[1])}"]` : "";
    const namePart = inputNameMatch ? `[name="${quoteAttr(inputNameMatch[1])}"]` : "";
    const valuePart = inputValueMatch ? `[value="${quoteAttr(inputValueMatch[1])}"]` : "";
    const scopedRadioSelector =
      typePart || namePart || valuePart
        ? `css=label:has(input${typePart}${namePart}${valuePart}):visible`
        : "";
    if (scopedRadioSelector && !selectors.some((entry) => entry.selector === scopedRadioSelector)) {
      selectors.unshift({
        selector: scopedRadioSelector,
        rank: 0,
        reason: "Label selector scoped by child input attributes for reliable click behavior."
      });
    }
    if (isShortText(labelText)) {
      const labelTextSelector = `css=label:has-text("${quoteAttr(labelText)}"):visible`;
      if (!selectors.some((entry) => entry.selector === labelTextSelector)) {
        selectors.unshift({
          selector: labelTextSelector,
          rank: 0,
          reason: "Visible label text selector for direct option clicking."
        });
      }
    }
  }
  const headingLikeTag = ["h1", "h2", "h3", "h4", "h5", "h6", "p", "div", "span"].includes(
    String(parsed.tag || "").toLowerCase()
  );
  const stableTextSnippet = extractStableTextSnippet(parsed.text);
  if (intent.wantsWaitOnly && headingLikeTag && stableTextSnippet) {
    const headingXPathSelector =
      `xpath=//*[self::h1 or self::h2 or self::h3 or self::h4 or self::h5 or self::h6 or self::p or self::div or self::span]` +
      `[contains(normalize-space(.), "${quoteAttr(stableTextSnippet)}")]`;
    if (!selectors.some((entry) => entry.selector === headingXPathSelector)) {
      selectors.unshift({
        selector: headingXPathSelector,
        rank: 0,
        reason: "Tag-agnostic text selector for confirmation messages when final render tag can vary."
      });
    }
  }
  const topLayerSelector = getTopLayerSelector(html);
  if (intent.wantsWaitOnly && topLayerSelector && !selectors.some((entry) => entry.selector === topLayerSelector)) {
    selectors.unshift({
      selector: topLayerSelector,
      rank: 1,
      reason: "Top-layer selector for visibility checks on the rendered container."
    });
  }
  const firstRowSelector = selectors.find(
    (entry) =>
      entry.selector.includes("tbody > tr:not(.no-records-found):first-child") ||
      entry.selector.includes('[data-index="0"]') ||
      entry.selector.includes(".tt-suggestion") && entry.selector.includes("first")
  )?.selector;
  const primary = (intent.wantsFirstRow && firstRowSelector) || selectors[0]?.selector || "css=div";
  const primaryIsEmptyRowSelector =
    primary.includes("tr.no-records-found") ||
    (primary.includes(".no-records-found") && !primary.includes(":not(.no-records-found)"));
  const clickSelector = primaryIsEmptyRowSelector
    ? selectors.find((entry) => !entry.selector.includes("no-records-found"))?.selector || primary
    : primary;
  const typeSelector = selectors.find((entry) => entry.selector.startsWith("css=input"))?.selector || clickSelector;
  const typeValue = intent.inferredTypeValue || "sample";
  const waitSelector = intent.wantsWaitOnly && topLayerSelector ? topLayerSelector : primary;
  const waitIsPdfContainer = /#viewerContainer\b|#viewer\.pdfViewer\b|\.page\[data-loaded="true"\]/.test(waitSelector);
  const waitPresentSelector = waitSelector.replace(/:visible\b/g, "");
  const clickIsModalClose = /button\.close|aria-label="Close"|data-dismiss="modal"/.test(clickSelector);
  const clickPresentSelector = clickSelector.replace(/:visible\b/g, "");

  const output = [
    "# Selector Suggestion",
    "",
    `- Primary selector: \`${primary}\``,
    ...(description ? ["", `- Intent: ${description}`] : []),
    "",
    "## Selector Ranking",
    "- Priority order used by this tool: `id` -> `data-*` -> stable classes -> text -> generic tag",
    ...selectors.map((entry, idx) => `${idx + 1}. \`${entry.selector}\` (Rank ${entry.rank}) - ${entry.reason}`),
    "",
    "## Copy/Paste Examples",
    "```js",
    ...(intent.wantsTypeAction
      ? [
          `await h.waitForElementVisible(page, ${toBacktickLiteral(typeSelector)}, "10000", vars);`,
          `await h.type(page, ${toBacktickLiteral(typeSelector)}, ${toBacktickLiteral(typeValue)}, vars);`
        ]
      : intent.wantsWaitOnly
      ? [
          waitIsPdfContainer
            ? `await h.waitForElementPresent(page, ${toBacktickLiteral(waitPresentSelector)}, "10000", vars);`
            : `await h.waitForElementVisible(page, ${toBacktickLiteral(waitSelector)}, "10000", vars);`
        ]
      : intent.wantsSkipOnEmpty
      ? [
          "if (await h.isElementVisible(page, `css=tr.no-records-found`, \"1200\", vars)) {",
          "  // No rows available: continue to next step.",
          "} else {",
          `  await h.waitForElementVisible(page, ${toBacktickLiteral(clickSelector)}, "10000", vars);`,
          `  await h.click(page, ${toBacktickLiteral(clickSelector)}, vars);`,
          "}"
        ]
      : [
          clickIsModalClose
            ? `await h.waitForElementPresent(page, ${toBacktickLiteral(clickPresentSelector)}, "10000", vars);`
            : `await h.waitForElementVisible(page, ${toBacktickLiteral(clickSelector)}, "10000", vars);`,
          primaryIsEmptyRowSelector
            ? `// Empty-state row: verify presence and continue (no click needed)`
            : `await h.click(page, ${toBacktickLiteral(clickSelector)}, vars);`
        ]),
    "```",
    ""
  ].join("\n");

  fs.writeFileSync(outputPath, output, "utf8");
  console.log(`Generated: ${outputPath}`);
}

try {
  main();
} catch (err) {
  console.error(err.message || String(err));
  process.exit(1);
}
