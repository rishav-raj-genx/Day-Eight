import { useCallback, useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Box, Button, Checkbox, CodeBlock, DynamicTable, Heading, Inline, Label, SectionMessage,
  Select, Spinner, Stack, Text, TextArea, Textfield, useProductContext,
  HorizontalStackBarChart
} from '@forge/react';
import { events, invoke } from '@forge/bridge';
import type { RuleReviewView } from '../domain/review';
import type { Comparator } from '../domain/types';
import type { IssueReviewStateResponse, MutationResult } from '../server/reviewService';
import { authorRule, ResponseGate, reviewNote, rangeBands, SAMPLE_BLOCK } from './presentation';

function unwrap<T extends { status: string }>(response: T | { body: T }): T {
  return 'body' in response ? response.body : response;
}

interface CopyTextProps { label: string; value: string }
function CopyText({ label, value }: CopyTextProps) {
  const [open, setOpen] = useState(false);
  return <Stack space="space.100">
    <Button onClick={() => setOpen(!open)}>{label}</Button>
    {open && <Stack><Text>Select this text and use your system copy command.</Text>
      <TextArea aria-label={label} value={value} isReadOnly /></Stack>}
  </Stack>;
}

interface RuleCardProps {
  view: RuleReviewView;
  state: IssueReviewStateResponse;
  disabled: boolean;
  refresh: () => Promise<void>;
  report: (message: string) => void;
}
function RuleCard({ view, state, disabled, refresh, report }: RuleCardProps) {
  const [evidence, setEvidence] = useState('');
  const [observations, setObservations] = useState('');
  const [input, setInput] = useState(String(view.testCard?.primaryCase?.input ?? ''));
  const [observed, setObserved] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const lock = useRef(false);
  // Keep the operation ID across network failures so retrying cannot create a second event.
  const pending = useRef<{ signature: string; id: string } | null>(null);
  const mutate = async (method: string): Promise<void> => {
    if (disabled || lock.current || !view.currentDigest) return;
    lock.current = true;
    setBusy(true);
    try {
      const parsed = observations.trim().split('\n').filter(Boolean).map(line => {
        const match = /^(0|[1-9][0-9]*)\s*=\s*(true|false)$/.exec(line.trim());
        if (!match) throw new Error('Enter one observed input=true or input=false per line.');
        return { input: Number(match[1]), observedResult: match[2] === 'true' };
      });
      if (method === 'recordCheck' && (observed === null || !/^(0|[1-9][0-9]*)$/.test(input))) {
        throw new Error('Enter a whole input and explicitly select the observed result.');
      }
      const payload = { ruleId: view.ruleId, expectedGeneration: state.generation,
        expectedRevision: view.storedRevision?.revision ?? 0, viewedDigest: view.currentDigest,
        evidenceRef: evidence, observations: parsed, input: Number(input), observedResult: observed };
      const signature = JSON.stringify({ method, payload });
      if (pending.current?.signature !== signature) pending.current = { signature, id: crypto.randomUUID() };
      const result = unwrap(await invoke<MutationResult>(method, { ...payload, operationId: pending.current.id }));
      setMessage(result.message);
      report(result.message);
      if (result.status === 'ok' || result.status === 'idempotent') {
        pending.current = null;
        setObservations('');
        setObserved(null);
      }
      await refresh();
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : 'Review request failed. Refresh and retry.';
      setMessage(detail);
      report(detail);
    } finally { lock.current = false; setBusy(false); }
  };
  const intervals = view.comparison?.intervals ?? [];
  const range = rangeBands(view);
  const witness = view.testCard?.primaryCase;
  const examples = view.storedRevision?.examples ?? [];
  return <Box padding="space.150" backgroundColor="color.background.neutral.subtle">
    <Stack space="space.150">
      <Heading as="h3">{view.ruleId} · {view.currentRule?.label ?? (view.status === 'Unavailable' ? 'Rule unavailable' : 'Removed rule')}</Heading>
      <Text>{view.status}</Text>
      {witness && <Heading as="h2">{`Try ${view.currentRule?.unit === 'days' ? 'day ' : ''}${witness.input}`}</Heading>}
      <Text>{`Previous: ${view.storedRevision?.rule.rawExpression ?? 'No baseline'} · Current: ${view.currentRule?.rawExpression ?? (view.status === 'Unavailable' ? 'Unavailable' : 'Removed')}`}</Text>
      {view.comparison?.status === 'changed' && <Text>{`${view.replay?.distinguishingExamples.length ?? 0} of ${examples.length} saved examples distinguish the rules. ${view.comparison.totalChanged} whole input${view.comparison.totalChanged === 1 ? '' : 's'} ${view.comparison.totalChanged === 1 ? 'has' : 'have'} different answers.`}</Text>}
      {view.equivalenceNote && <Text>{view.equivalenceNote} No new distinguishing input.</Text>}
      {view.comparison?.meaningMismatchReason && <SectionMessage title="Check meaning" appearance="warning"><Text>{view.comparison.meaningMismatchReason}</Text></SectionMessage>}
      {intervals.map(interval => <Stack key={String(interval.start)} space="space.100">
        <Text>{`${interval.start} through ${interval.end}: previous ${interval.oldResult}, current ${interval.newResult}. Candidate ${interval.firstInput}.`}</Text>
      </Stack>)}
      {range && <Stack space="space.100">
        <HorizontalStackBarChart height={420} hideMenu title="Previous and current decisions"
          subtitle={`Zoom ${range.min}–${range.max} inclusive. Shared axis counts whole inputs from offset ${range.min}; full domain 0–1,000,000.`}
          data={range.bands} xAccessor="decision" yAccessor="count" colorAccessor="segment" />
        <Text>{`Saved inputs: ${examples.map(example => example.input).join(', ') || 'None'}. Candidate: ${witness?.input ?? 'None'}. Exact band boundaries and answers follow.`}</Text>
      </Stack>}
      {intervals.length > 0 && <DynamicTable caption="Exact changed intervals (inclusive)" head={{ cells: ['From', 'Through', 'Previous', 'Current', 'Candidate'].map(content => ({ content })) }}
        rows={intervals.map(interval => ({ key: String(interval.start), cells: [interval.start, interval.end, String(interval.oldResult), String(interval.newResult), interval.firstInput].map(content => ({ content })) }))} />}
      {examples.length > 0 && <DynamicTable caption="Previously observed examples — not fresh test runs" head={{ cells: ['Input', 'Observed', 'Reference', 'Observed at'].map(content => ({ content })) }}
        rows={examples.map(example => ({ key: example.id, cells: [example.input, String(example.observedResult), example.evidenceRef, example.observedAt].map(content => ({ content })) }))} />}
      {(view.storedRevision?.candidateChecks.length ?? 0) > 0 && <DynamicTable caption="Recorded checks — earlier snapshots may be historical" head={{ cells: ['Input', 'Observed', 'Reference', 'Observed at'].map(content => ({ content })) }}
        rows={view.storedRevision?.candidateChecks.map(example => ({ key: example.id, cells: [example.input, String(example.observedResult), example.evidenceRef, example.observedAt].map(content => ({ content })) }))} />}
      {view.storedRevision && <Text>{`Reviewed by ${view.storedRevision.reviewedBy} at ${view.storedRevision.reviewedAt}. Reference: ${view.storedRevision.evidenceRef}`}</Text>}
      {view.testCard && <Stack space="space.100">
        <CodeBlock language="text" text={view.testCard.givenWhenThen} />
        <CopyText label="Copy JSON test vector" value={JSON.stringify(view.testCard.jsonVector, null, 2)} />
      </Stack>}
      {view.replay && view.replay.untestedIntervals.length > 0 && <Text>{`Untested intervals: ${view.replay.untestedIntervals.map(range => `${range.start}–${range.end}`).join(', ')}. Recording one direction does not test every input.`}</Text>}
      <CopyText label="Copy review note" value={reviewNote(view)} />
      {!disabled && view.currentRule && view.status !== 'Check meaning' && view.status !== 'Unavailable' && <Stack space="space.100">
        <Label labelFor={`${view.ruleId}-evidence`}>Evidence reference (required, at most 40 characters)</Label>
        <Textfield id={`${view.ruleId}-evidence`} value={evidence} onChange={event => setEvidence(event.target.value)} maxLength={40} isDisabled={busy} />
        {view.status === 'No baseline' ? <Stack space="space.100">
          <Label labelFor={`${view.ruleId}-observations`}>Actual observations, one input=true or input=false per line</Label>
          <TextArea id={`${view.ruleId}-observations`} value={observations} onChange={event => setObservations(event.target.value)} isDisabled={busy} />
          <Button isDisabled={busy} onClick={() => void mutate('recordBaseline')}>Approve baseline with these observations</Button>
        </Stack> : witness && <Stack space="space.100">
          <Label labelFor={`${view.ruleId}-input`}>Freshly checked input</Label>
          <Textfield id={`${view.ruleId}-input`} value={input} onChange={event => setInput(event.target.value)} isDisabled={busy} />
          <Label labelFor={`${view.ruleId}-result`}>Actual observed result</Label>
          <Select inputId={`${view.ruleId}-result`} placeholder="Select observed result" options={[{ label: 'true', value: 'true' }, { label: 'false', value: 'false' }]}
            value={observed === null ? null : { label: String(observed), value: String(observed) }}
            onChange={option => setObserved(option?.value === 'true' ? true : option?.value === 'false' ? false : null)} isDisabled={busy} />
          <Button isDisabled={busy} onClick={() => void mutate('recordCheck')}>Record check</Button>
          <Button isDisabled={busy || !view.directionCoverage?.readyToRebaseline} onClick={() => void mutate('rebaselineRule')}>Confirm and approve this rule only</Button>
          {view.directionCoverage?.hasMismatch && <Text>Observed result does not match. This review stays open.</Text>}
        </Stack>}
      </Stack>}
      {message && <SectionMessage title="Review result"><Text>{message}</Text></SectionMessage>}
    </Stack>
  </Box>;
}

function AuthoringHelper() {
  const [id, setId] = useState('BAG');
  const [label, setLabel] = useState('Carry-on permitted');
  const [variable, setVariable] = useState('weight_grams');
  const [operator, setOperator] = useState<Comparator>('<');
  const [threshold, setThreshold] = useState('8000');
  const [output, setOutput] = useState('');
  return <Stack space="space.100">
    <Heading as="h3">Build a rule line</Heading>
    {[{ name: 'ID', value: id, change: setId }, { name: 'Label', value: label, change: setLabel },
      { name: 'Variable with unit suffix', value: variable, change: setVariable }, { name: 'Threshold', value: threshold, change: setThreshold }].map(field =>
      <Stack key={field.name}><Label labelFor={`author-${field.name}`}>{field.name}</Label><Textfield id={`author-${field.name}`} value={field.value} onChange={event => field.change(event.target.value)} /></Stack>)}
    <Label labelFor="author-operator">Comparison (true means permitted)</Label>
    <Select inputId="author-operator" value={{ label: operator, value: operator }} options={(['<', '<=', '>', '>=', '==', '!='] as Comparator[]).map(value => ({ label: value, value }))}
      onChange={option => { if (option) setOperator(option.value as Comparator); }} />
    <Button onClick={() => { try { setOutput(authorRule(id, label, variable, operator, threshold)); }
      catch (error: unknown) { setOutput(error instanceof Error ? error.message : 'Invalid rule.'); } }}>Build line</Button>
    {output && <CodeBlock language="text" text={output} />}
  </Stack>;
}

interface ResetReviewsProps {
  generation: number;
  refresh: () => Promise<void>;
  report: (message: string) => void;
}
function ResetReviews({ generation, refresh, report }: ResetReviewsProps) {
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const operation = useRef(crypto.randomUUID());
  const lock = useRef(false);
  const clear = async (): Promise<void> => {
    if (!confirmed || lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const result = unwrap(await invoke<MutationResult>('clearIssueReviews', {
        expectedGeneration: generation, operationId: operation.current, confirmClear: true
      }));
      report(result.message);
      await refresh();
    } catch (error: unknown) {
      report(error instanceof Error ? error.message : 'Unable to clear reviews. Refresh and retry.');
    } finally { lock.current = false; setBusy(false); }
  };
  return <Stack space="space.100">
    <Heading as="h3">Reset synthetic review data</Heading>
    <Text>Use only on a synthetic issue. This hides this issue's saved reviews and invalidates old forms. Earlier records remain in Forge storage; this is not permanent erasure. Jira content is unchanged.</Text>
    <Checkbox label="I confirm this issue's app review records should be reset" isChecked={confirmed}
      onChange={event => setConfirmed(event.target.checked === true)} isDisabled={busy} />
    <Button isDisabled={!confirmed || busy} onClick={() => void clear()}>Reset this issue's reviews</Button>
  </Stack>;
}

function App() {
  const context = useProductContext();
  const identity = JSON.stringify(context ?? null);
  const gate = useRef(new ResponseGate());
  const [state, setState] = useState<IssueReviewStateResponse | null>(null);
  const [loadedIdentity, setLoadedIdentity] = useState('');
  const [loadedSample, setLoadedSample] = useState(false);
  const [loading, setLoading] = useState(false);
  const [sample, setSample] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => { setNotice(''); }, [identity, sample]);
  const refresh = useCallback(async (): Promise<void> => {
    const ticket = gate.current.next();
    setLoading(true); setError('');
    try {
      const result = unwrap(await invoke<IssueReviewStateResponse>(sample ? 'trySample' : 'loadReviewPanel'));
      if (gate.current.accepts(ticket)) { setState(result); setLoadedIdentity(identity); setLoadedSample(sample); }
    } catch (failure: unknown) {
      if (gate.current.accepts(ticket)) { setState(null); setError(failure instanceof Error ? failure.message : 'Unable to read Jira.'); }
    } finally { if (gate.current.accepts(ticket)) setLoading(false); }
  }, [identity, sample]);
  useEffect(() => {
    void refresh();
    return () => { gate.current.next(); };
  }, [refresh]);
  useEffect(() => {
    let disposed = false;
    const subscription = events.on('JIRA_ISSUE_CHANGED', () => { void refresh(); });
    void subscription.then(handle => { if (disposed) handle.unsubscribe(); }).catch(() => {
      if (!disposed) setError('Automatic refresh unavailable. Use Refresh from Jira.');
    });
    return () => { disposed = true; void subscription.then(handle => handle.unsubscribe()).catch(() => undefined); };
  }, [refresh]);
  // Never render evidence from a previous issue/account, including during the effect cleanup window.
  const active = loadedIdentity === identity && loadedSample === sample ? state : null;
  const rules = active?.rules ?? [];
  const changed = rules.filter(rule => rule.comparison?.status === 'changed').length;
  const unchanged = rules.filter(rule => rule.status === 'Reviewed').length;
  return <Stack space="space.200">
    <Heading as="h2">Day Eight</Heading>
    <Text>Find the first case where the old and new rules disagree.</Text>
    <Inline space="space.100" shouldWrap>
      <Button onClick={() => { if (sample) setSample(false); else void refresh(); }} isDisabled={loading}>Refresh from Jira</Button>
      <Button onClick={() => setSample(!sample)} isDisabled={loading}>{sample ? 'Leave sample' : 'Try sample locally'}</Button>
    </Inline>
    {sample && <SectionMessage title="Sample only · no persistence" appearance="warning"><Text>Illustrative synthetic observations. This preview cannot add reviews to Jira data.</Text></SectionMessage>}
    {loading && <Spinner label="Reading Jira issue" />}
    {error && <SectionMessage title="Unable to refresh" appearance="error"><Text>{error}</Text></SectionMessage>}
    {notice && <SectionMessage title="Last review action"><Text>{notice}</Text></SectionMessage>}
    {active && active.status !== 'ok' && <SectionMessage title={active.status} appearance="warning"><Text>{active.message ?? 'Open Day Eight in an accessible Jira issue and refresh.'}</Text></SectionMessage>}
    {active?.status === 'ok' && <Stack space="space.150">
      <Heading as="h3">{`${active.issueKey} · ${changed} rule${changed === 1 ? '' : 's'} changed · ${unchanged} unchanged`}</Heading>
      <Text>{`Last read: ${active.lastReadAt ?? 'Unknown'} · Jira updated: ${active.updated ?? 'Sample / unavailable'}`}</Text>
      {active.parseStatus === 'invalid' && <SectionMessage title="Fix the rule section before reviewing" appearance="warning"><Text>Comparison is unavailable. Saved evidence has not been cleared.</Text></SectionMessage>}
      {(active.parseIssues ?? []).map((issue, index) => <SectionMessage key={String(index)} title={`Rule line ${issue.lineNumber ?? '?'} · ${issue.code}`} appearance="warning"><Text>{issue.message} {issue.repair}</Text></SectionMessage>)}
      {rules.map(rule => <RuleCard key={`${active.issueId}-${sample}-${rule.ruleId}-${rule.currentDigest}-${rule.storedRevision?.revision ?? 0}`} view={rule} state={active}
        disabled={sample || loading || !active.canEdit || active.parseStatus !== 'ok'} refresh={refresh} report={setNotice} />)}
      {!active.canEdit && !sample && <Text>Read only. Jira Edit Issues permission is required to record reviews.</Text>}
      {active.retentionNotice && <Text>{active.retentionNotice}</Text>}
      {!sample && active.canEdit && active.generation !== undefined && <ResetReviews
        key={`${active.issueId}-${active.generation}`} generation={active.generation} refresh={refresh} report={setNotice} />}
    </Stack>}
    <Heading as="h3">Start with your Jira description</Heading>
    <Text>Copy the example into the normal Jira description editor, save, then Refresh from Jira. Record actual observations and a short evidence reference. Edit one condition in Jira to find a missing check.</Text>
    <CopyText label="Copy example" value={SAMPLE_BLOCK} />
    <CodeBlock language="text" text={SAMPLE_BLOCK} />
    <Text>One rule per line between Acceptance checks and End checks. IDs must be unique. Use a variable with a unit suffix, a comparison and a whole threshold from 0 to 1,000,000. No fractions or compound expressions. An outcome of true means the labeled condition is satisfied.</Text>
    <AuthoringHelper />
    <Text>Day Eight compares requirements. It does not execute tests or edit your Jira issue.</Text>
  </Stack>;
}

ForgeReconciler.render(<App />);
