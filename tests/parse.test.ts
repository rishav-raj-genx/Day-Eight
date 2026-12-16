import test from 'node:test';
import assert from 'node:assert/strict';
import { parseJiraDescription, parseRuleText } from '../src/domain/parse';
import { AdfDocument } from '../src/domain/types';

interface ParserCase {
  name: string;
  input: AdfDocument | string | null;
  expectedStatus: 'empty' | 'ok' | 'invalid';
  expectedRuleCount: number;
  expectedIds?: string[];
  expectedIssueCode?: string;
}

const CASES: ParserCase[] = [
  {
    name: 'parses sample plain text block',
    input: [
      'Acceptance checks',
      'RET | Refund allowed | age_days <= 7',
      'SHIP | Free shipping | basket_cents >= 5000',
      'End checks'
    ].join('\n'),
    expectedStatus: 'ok',
    expectedRuleCount: 2,
    expectedIds: ['RET', 'SHIP']
  },
  {
    name: 'parses ADF paragraphs with formatting marks and hard breaks',
    input: {
      type: 'doc',
      version: 1,
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Context prose before rules.' }]
        },
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [{ type: 'text', text: 'Unrelated table outside section' }]
            }
          ]
        },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Acceptance checks', marks: [{ type: 'strong' }] },
            { type: 'hardBreak' },
            { type: 'text', text: 'RET | Refund ', marks: [{ type: 'em' }] },
            { type: 'text', text: 'allowed | ' },
            { type: 'text', text: 'age_days ≤ 7', marks: [{ type: 'code' }] },
            { type: 'hardBreak' },
            { type: 'text', text: 'SHIP | Free shipping | basket_cents ≥ 5000' },
            { type: 'hardBreak' },
            { type: 'text', text: 'End checks' }
          ]
        }
      ]
    },
    expectedStatus: 'ok',
    expectedRuleCount: 2,
    expectedIds: ['RET', 'SHIP']
  },
  {
    name: 'parses bulletList items inside section',
    input: {
      type: 'doc',
      version: 1,
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Acceptance checks' }] },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [{ type: 'text', text: 'BAG | Carry-on permitted | weight_grams < 8000' }]
                }
              ]
            }
          ]
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'End checks' }] }
      ]
    },
    expectedStatus: 'ok',
    expectedRuleCount: 1,
    expectedIds: ['BAG']
  },
  {
    name: 'rejects duplicate IDs',
    input: [
      'Acceptance checks',
      'RET | Refund allowed | age_days <= 7',
      'RET | Duplicate refund | age_days <= 30',
      'End checks'
    ].join('\n'),
    expectedStatus: 'invalid',
    expectedRuleCount: 1,
    expectedIssueCode: 'duplicate_id'
  },
  {
    name: 'rejects missing End checks delimiter',
    input: ['Acceptance checks', 'RET | Refund allowed | age_days <= 7'].join('\n'),
    expectedStatus: 'invalid',
    expectedRuleCount: 0,
    expectedIssueCode: 'missing_delimiter'
  },
  {
    name: 'rejects compound rule with &&',
    input: [
      'Acceptance checks',
      'RET | Refund allowed | age_days >= 1 && age_days <= 7',
      'End checks'
    ].join('\n'),
    expectedStatus: 'invalid',
    expectedRuleCount: 0,
    expectedIssueCode: 'compound_expression'
  },
  {
    name: 'rejects chained inequality',
    input: ['Acceptance checks', 'RET | Refund allowed | 0 <= age_days <= 7', 'End checks'].join('\n'),
    expectedStatus: 'invalid',
    expectedRuleCount: 0,
    expectedIssueCode: 'compound_expression'
  },
  {
    name: 'rejects link mark inside rule line',
    input: {
      type: 'doc',
      version: 1,
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Acceptance checks' }] },
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'RET | Refund allowed | age_days <= 7',
              marks: [{ type: 'link', attrs: { href: 'https://example.com/hidden' } }]
            }
          ]
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'End checks' }] }
      ]
    },
    expectedStatus: 'invalid',
    expectedRuleCount: 0,
    expectedIssueCode: 'link_mark'
  },
  {
    name: 'rejects fractional or out-of-range numbers',
    input: ['Acceptance checks', 'RET | Refund allowed | age_days <= 7.5', 'End checks'].join('\n'),
    expectedStatus: 'invalid',
    expectedRuleCount: 0,
    expectedIssueCode: 'invalid_number'
  },
  {
    name: 'returns empty when no section exists',
    input: 'Just a regular Jira description.',
    expectedStatus: 'empty',
    expectedRuleCount: 0
  }
];

test('B1 table-driven parser tests', () => {
  for (const tc of CASES) {
    const result =
      typeof tc.input === 'string' ? parseRuleText(tc.input) : parseJiraDescription(tc.input);
    assert.equal(result.status, tc.expectedStatus, `${tc.name}: status mismatch`);
    assert.equal(result.rules.length, tc.expectedRuleCount, `${tc.name}: rule count mismatch`);
    if (tc.expectedIds) {
      assert.deepEqual(
        result.rules.map((r) => r.id),
        tc.expectedIds,
        `${tc.name}: rule IDs mismatch`
      );
    }
    if (tc.expectedIssueCode) {
      assert.ok(
        result.issues.some((i) => i.code === tc.expectedIssueCode),
        `${tc.name}: expected issue ${tc.expectedIssueCode}, got ${JSON.stringify(result.issues)}`
      );
    }
  }
});

test('B1 normalizes Unicode operators and infers units', () => {
  const result = parseRuleText(
    ['Acceptance checks', 'RET | Refund | age_days ≠ 0', 'End checks'].join('\n')
  );
  assert.equal(result.status, 'ok');
  assert.equal(result.rules[0].operator, '!=');
  assert.equal(result.rules[0].unit, 'days');
  assert.equal(result.rules[0].threshold, 0);
});
