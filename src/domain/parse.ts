import {
  AdfDocument,
  AdfNode,
  Comparator,
  DOMAIN_MAX,
  DOMAIN_MIN,
  MAX_LABEL_LENGTH,
  MAX_RULES,
  ParsedRule,
  ParseIssue,
  ParseResult
} from './types';

const START_MARKER = 'acceptance checks';
const END_MARKER = 'end checks';
const ID_REGEX = /^[A-Z][A-Z0-9_]{0,15}$/;
const VAR_REGEX = /^[a-z][a-z0-9_]*$/;
const NONNEG_INT_REGEX = /^(0|[1-9][0-9]{0,6})$/;
const EXPR_REGEX = /^([a-z][a-z0-9_]*)\s*(<=|>=|==|!=|<|>|≤|≥|≠)\s*(.+)$/;
const COMPOUND_REGEX = /(&&|\|\||\band\b|\bor\b|;|,)/i;
const MULTI_OP_REGEX = /(<=|>=|==|!=|<|>|≤|≥|≠).*(<=|>=|==|!=|<|>|≤|≥|≠)/;

const UNICODE_OP_MAP: Record<string, Comparator> = {
  '<': '<',
  '<=': '<=',
  '>': '>',
  '>=': '>=',
  '==': '==',
  '!=': '!=',
  '≤': '<=',
  '≥': '>=',
  '≠': '!='
};

interface ExtractedLine {
  text: string;
  hasLinkMark: boolean;
  unsupportedInlineTypes: string[];
}

function inferUnit(variable: string): string {
  const parts = variable.split('_');
  if (parts.length > 1) {
    const suffix = parts[parts.length - 1];
    if (suffix && suffix.length > 0) {
      return suffix;
    }
  }
  return 'whole units';
}

function collectPlainText(node: AdfNode | undefined): string {
  if (!node || typeof node !== 'object') return '';
  if (node.type === 'text' && typeof node.text === 'string') {
    return node.text;
  }
  if (node.type === 'hardBreak') {
    return '\n';
  }
  if (Array.isArray(node.content)) {
    return node.content.map(collectPlainText).join('');
  }
  return '';
}

function extractInlineLines(node: AdfNode): ExtractedLine[] {
  const lines: ExtractedLine[] = [];
  let currentText = '';
  let currentHasLink = false;
  let currentUnsupported: string[] = [];

  const flush = (): void => {
    lines.push({
      text: currentText.trim(),
      hasLinkMark: currentHasLink,
      unsupportedInlineTypes: [...currentUnsupported]
    });
    currentText = '';
    currentHasLink = false;
    currentUnsupported = [];
  };

  const walkInline = (inline: AdfNode): void => {
    if (!inline || typeof inline !== 'object') return;
    if (inline.type === 'text' && typeof inline.text === 'string') {
      const hasLink = Array.isArray(inline.marks) && inline.marks.some((m) => m.type === 'link');
      if (hasLink) {
        currentHasLink = true;
      }
      const parts = inline.text.split(/\r?\n/);
      for (let i = 0; i < parts.length; i += 1) {
        if (i > 0) flush();
        currentText += parts[i];
      }
      return;
    }
    if (inline.type === 'hardBreak') {
      flush();
      return;
    }
    if (Array.isArray(inline.content)) {
      for (const child of inline.content) {
        walkInline(child);
      }
      return;
    }
    if (inline.type) {
      currentUnsupported.push(inline.type);
    }
  };

  if (Array.isArray(node.content)) {
    for (const child of node.content) {
      walkInline(child);
    }
  }
  flush();
  return lines.filter(
    (line) => line.text.length > 0 || line.hasLinkMark || line.unsupportedInlineTypes.length > 0
  );
}

interface BlockExtraction {
  lines: ExtractedLine[];
  issues: ParseIssue[];
}

function extractFromAdf(adf: AdfDocument): BlockExtraction {
  const lines: ExtractedLine[] = [];
  const issues: ParseIssue[] = [];

  if (!Array.isArray(adf.content)) {
    return { lines, issues };
  }

  let insideSection = false;

  const recordLine = (line: ExtractedLine): void => {
    const lower = line.text.toLowerCase();
    if (lower === START_MARKER) {
      insideSection = true;
    }
    lines.push(line);
    if (lower === END_MARKER) {
      insideSection = false;
    }
  };

  for (const block of adf.content) {
    if (!block || typeof block !== 'object') continue;

    if (block.type === 'paragraph' || block.type === 'heading') {
      for (const line of extractInlineLines(block)) {
        recordLine(line);
      }
      continue;
    }

    if (block.type === 'bulletList' || block.type === 'orderedList') {
      if (Array.isArray(block.content)) {
        for (const item of block.content) {
          if (!item || typeof item !== 'object' || !Array.isArray(item.content)) continue;
          for (const child of item.content) {
            if (child.type === 'paragraph' || child.type === 'heading') {
              for (const line of extractInlineLines(child)) {
                recordLine(line);
              }
            } else if (insideSection) {
              issues.push({
                code: 'unsupported_adf',
                message: `Unsupported nested block "${child.type}" inside Acceptance checks list.`,
                repair: 'Use plain list items or paragraphs without nested tables or code blocks.'
              });
            }
          }
        }
      }
      continue;
    }

    const blockText = collectPlainText(block).toLowerCase();
    const mentionsDelimiter =
      blockText.includes(START_MARKER) || blockText.includes(END_MARKER);

    if (insideSection || mentionsDelimiter) {
      issues.push({
        code: 'unsupported_adf',
        message: `Unsupported Jira block "${block.type}" used for acceptance checks.`,
        repair: 'Move Acceptance checks out of tables, code blocks, or panels into plain paragraphs or list items.'
      });
    }
  }

  return { lines, issues };
}

function parseSingleRow(line: ExtractedLine, lineNumber: number): { rule?: ParsedRule; issue?: ParseIssue } {
  const raw = line.text;

  if (line.hasLinkMark) {
    return {
      issue: {
        code: 'link_mark',
        lineNumber,
        rawLine: raw,
        message: `Line ${lineNumber} contains a hyperlink mark that may hide URL context.`,
        repair: 'Remove the hyperlink formatting from this rule line so only plain text remains.'
      }
    };
  }

  if (line.unsupportedInlineTypes.length > 0) {
    return {
      issue: {
        code: 'unsupported_adf',
        lineNumber,
        rawLine: raw,
        message: `Line ${lineNumber} contains unsupported inline Jira component (${line.unsupportedInlineTypes.join(', ')}).`,
        repair: 'Replace mentions, emojis, dates, or status lozenges inside Acceptance checks with plain text.'
      }
    };
  }

  const parts = raw.split('|').map((p) => p.trim());
  if (parts.length !== 3) {
    return {
      issue: {
        code: 'malformed_row',
        lineNumber,
        rawLine: raw,
        message: `Line ${lineNumber} must have 3 pipe-separated parts: ID | Label | condition.`,
        repair: 'Format the row as: RET | Refund allowed | age_days <= 7'
      }
    };
  }

  const [id, label, rawExpression] = parts;

  if (!ID_REGEX.test(id)) {
    return {
      issue: {
        code: 'invalid_id',
        lineNumber,
        rawLine: raw,
        ruleId: id,
        message: `Rule ID "${id}" on line ${lineNumber} must be uppercase letters, digits, or underscores (1–16 chars).`,
        repair: 'Use a short uppercase ID starting with a letter, such as RET or SHIP.'
      }
    };
  }

  if (label.length === 0 || label.length > MAX_LABEL_LENGTH) {
    return {
      issue: {
        code: 'invalid_label',
        lineNumber,
        rawLine: raw,
        ruleId: id,
        message: `Rule ${id} on line ${lineNumber} needs a short non-empty label (1–${MAX_LABEL_LENGTH} characters).`,
        repair: 'Provide a concise outcome label between the two | separators.'
      }
    };
  }

  if (COMPOUND_REGEX.test(rawExpression) || MULTI_OP_REGEX.test(rawExpression)) {
    return {
      issue: {
        code: 'compound_expression',
        lineNumber,
        rawLine: raw,
        ruleId: id,
        message: `Rule ${id} on line ${lineNumber} uses a compound or multi-operator expression.`,
        repair: 'Split compound conditions into separate rules with a single variable, comparator, and whole number.'
      }
    };
  }

  const exprMatch = EXPR_REGEX.exec(rawExpression);
  if (!exprMatch) {
    return {
      issue: {
        code: 'invalid_expression',
        lineNumber,
        rawLine: raw,
        ruleId: id,
        message: `Rule ${id} on line ${lineNumber} has an invalid condition "${rawExpression}".`,
        repair: 'Use one lowercase variable, one comparator (< <= > >= == !=), and one whole integer (e.g. age_days <= 7).'
      }
    };
  }

  const [, variable, rawOp, rawThreshold] = exprMatch;
  if (!VAR_REGEX.test(variable)) {
    return {
      issue: {
        code: 'invalid_expression',
        lineNumber,
        rawLine: raw,
        ruleId: id,
        message: `Variable "${variable}" in rule ${id} must be lowercase snake_case.`,
        repair: 'Rename the variable to lowercase letters, digits, and underscores (e.g. age_days).'
      }
    };
  }

  const operator = UNICODE_OP_MAP[rawOp];
  if (!operator) {
    return {
      issue: {
        code: 'invalid_expression',
        lineNumber,
        rawLine: raw,
        ruleId: id,
        message: `Unsupported comparator "${rawOp}" in rule ${id}.`,
        repair: 'Use one of: <, <=, >, >=, ==, !=.'
      }
    };
  }

  const trimmedThreshold = rawThreshold.trim();
  if (!NONNEG_INT_REGEX.test(trimmedThreshold)) {
    return {
      issue: {
        code: 'invalid_number',
        lineNumber,
        rawLine: raw,
        ruleId: id,
        message: `Threshold "${trimmedThreshold}" in rule ${id} must be a whole integer without units, commas, decimals, or signs.`,
        repair: `Use a whole integer from ${DOMAIN_MIN} to ${DOMAIN_MAX} and encode units in the variable name (e.g. basket_cents).`
      }
    };
  }

  const threshold = Number(trimmedThreshold);
  if (!Number.isInteger(threshold) || threshold < DOMAIN_MIN || threshold > DOMAIN_MAX) {
    return {
      issue: {
        code: 'invalid_number',
        lineNumber,
        rawLine: raw,
        ruleId: id,
        message: `Threshold ${trimmedThreshold} in rule ${id} is outside the supported range ${DOMAIN_MIN}..${DOMAIN_MAX}.`,
        repair: `Choose a whole integer between ${DOMAIN_MIN} and ${DOMAIN_MAX} inclusive.`
      }
    };
  }

  return {
    rule: {
      id,
      label,
      variable,
      unit: inferUnit(variable),
      operator,
      threshold,
      rawExpression: `${variable} ${operator} ${threshold}`,
      rawLine: raw,
      lineNumber
    }
  };
}

function parseExtractedLines(lines: ExtractedLine[], structuralIssues: ParseIssue[]): ParseResult {
  const rawLines = lines.map((l) => l.text);
  const issues: ParseIssue[] = [...structuralIssues];

  const startIndices: number[] = [];
  const endIndices: number[] = [];

  lines.forEach((line, idx) => {
    const lower = line.text.toLowerCase();
    if (lower === START_MARKER) startIndices.push(idx);
    if (lower === END_MARKER) endIndices.push(idx);
  });

  if (startIndices.length === 0 && endIndices.length === 0) {
    if (issues.length > 0) {
      return {
        status: 'invalid',
        hasSection: false,
        rules: [],
        issues,
        rawLines
      };
    }
    return {
      status: 'empty',
      hasSection: false,
      rules: [],
      issues: [],
      rawLines
    };
  }

  if (startIndices.length > 1 || endIndices.length > 1) {
    issues.push({
      code: 'conflicting_section',
      message: 'Multiple "Acceptance checks" or "End checks" delimiters found.',
      repair: 'Keep exactly one "Acceptance checks" line and one "End checks" line in the issue description.'
    });
    return {
      status: 'invalid',
      hasSection: true,
      rules: [],
      issues,
      rawLines
    };
  }

  if (startIndices.length === 0 || endIndices.length === 0) {
    issues.push({
      code: 'missing_delimiter',
      message:
        startIndices.length === 0
          ? 'Found "End checks" without a matching "Acceptance checks" header.'
          : 'Found "Acceptance checks" without a matching "End checks" footer.',
      repair: 'Wrap the rule lines between "Acceptance checks" and "End checks".'
    });
    return {
      status: 'invalid',
      hasSection: false,
      rules: [],
      issues,
      rawLines
    };
  }

  const startIdx = startIndices[0];
  const endIdx = endIndices[0];
  if (endIdx < startIdx) {
    issues.push({
      code: 'conflicting_section',
      message: '"End checks" appears before "Acceptance checks".',
      repair: 'Place "Acceptance checks" above the rule rows and "End checks" below them.'
    });
    return {
      status: 'invalid',
      hasSection: true,
      rules: [],
      issues,
      rawLines
    };
  }

  const innerLines = lines.slice(startIdx + 1, endIdx);
  if (innerLines.length === 0) {
    issues.push({
      code: 'empty_section',
      message: 'The Acceptance checks section has no rule rows.',
      repair: 'Add 1 to 12 rule rows between "Acceptance checks" and "End checks".'
    });
    return {
      status: 'invalid',
      hasSection: true,
      rules: [],
      issues,
      rawLines
    };
  }

  if (innerLines.length > MAX_RULES) {
    issues.push({
      code: 'too_many_rules',
      message: `Found ${innerLines.length} rows; Day Eight supports at most ${MAX_RULES} rules per issue.`,
      repair: `Reduce the Acceptance checks block to ${MAX_RULES} or fewer rules.`
    });
    return {
      status: 'invalid',
      hasSection: true,
      rules: [],
      issues,
      rawLines
    };
  }

  const rules: ParsedRule[] = [];
  const seenIds = new Set<string>();

  innerLines.forEach((line, offset) => {
    const lineNumber = offset + 1;
    const { rule, issue } = parseSingleRow(line, lineNumber);
    if (issue) {
      issues.push(issue);
      return;
    }
    if (rule) {
      if (seenIds.has(rule.id)) {
        issues.push({
          code: 'duplicate_id',
          lineNumber,
          rawLine: line.text,
          ruleId: rule.id,
          message: `Duplicate rule ID "${rule.id}" on line ${lineNumber}.`,
          repair: `Give line ${lineNumber} a unique uppercase ID.`
        });
        return;
      }
      seenIds.add(rule.id);
      rules.push(rule);
    }
  });

  return {
    status: issues.length > 0 ? 'invalid' : 'ok',
    hasSection: true,
    rules,
    issues,
    rawLines
  };
}

export function parseRuleText(text: string): ParseResult {
  const lines: ExtractedLine[] = text
    .split(/\r?\n/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => ({
      text: part,
      hasLinkMark: false,
      unsupportedInlineTypes: []
    }));

  return parseExtractedLines(lines, []);
}

export function parseJiraDescription(description: AdfDocument | string | null | undefined): ParseResult {
  if (!description) {
    return {
      status: 'empty',
      hasSection: false,
      rules: [],
      issues: [],
      rawLines: []
    };
  }

  if (typeof description === 'string') {
    return parseRuleText(description);
  }

  const { lines, issues } = extractFromAdf(description);
  return parseExtractedLines(lines, issues);
}
