import React, { useCallback, useEffect, useState } from 'react';
import { events, invoke } from '@forge/bridge';

const SAMPLE_BLOCK = [
  'Acceptance checks',
  'RET | Refund allowed | age_days <= 7',
  'SHIP | Free shipping | basket_cents >= 5000',
  'End checks'
].join('\n');

const containerStyle = {
  fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  fontSize: '14px',
  lineHeight: 1.5,
  color: '#172B4D',
  padding: '12px'
};

const cardStyle = {
  border: '1px solid #DFE1E6',
  borderRadius: '6px',
  padding: '12px',
  backgroundColor: '#FAFBFC'
};

const preStyle = {
  margin: '8px 0 0',
  padding: '8px',
  borderRadius: '4px',
  backgroundColor: '#F4F5F7',
  border: '1px solid #DFE1E6',
  fontSize: '12px',
  overflowX: 'auto'
};

function App() {
  const [state, setState] = useState({ loading: true, data: null, error: null });

  const loadSummary = useCallback(async () => {
    setState((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const result = await invoke('getIssueSummary');
      setState({ loading: false, data: result, error: null });
    } catch (err) {
      setState({
        loading: false,
        data: null,
        error: err instanceof Error ? err.message : 'Failed to load issue summary.'
      });
    }
  }, []);

  useEffect(() => {
    loadSummary();
    const subscriptionPromise = events.on('JIRA_ISSUE_CHANGED', () => {
      loadSummary();
    });
    return () => {
      subscriptionPromise.then((sub) => sub.unsubscribe()).catch(() => {});
    };
  }, [loadSummary]);

  if (state.loading && !state.data) {
    return <div style={containerStyle}>Reading Jira issue...</div>;
  }

  if (state.error) {
    return (
      <div style={containerStyle}>
        <div style={cardStyle}>
          <strong>Unable to load Day Eight</strong>
          <p>{state.error}</p>
          <button type="button" onClick={loadSummary}>
            Refresh
          </button>
        </div>
      </div>
    );
  }

  const data = state.data || {};

  if (data.status === 'consent_required') {
    return (
      <div style={containerStyle}>
        <div style={cardStyle}>
          <strong>Authorization required ({data.issueKey})</strong>
          <p>{data.message}</p>
          <button type="button" onClick={loadSummary}>
            Retry after granting access
          </button>
        </div>
      </div>
    );
  }

  if (data.status === 'no_access' || data.status === 'no_context') {
    return (
      <div style={containerStyle}>
        <div style={cardStyle}>
          <strong>Issue unavailable</strong>
          <p>{data.message}</p>
        </div>
      </div>
    );
  }

  if (data.status === 'throttled' || data.status === 'network_error') {
    return (
      <div style={containerStyle}>
        <div style={cardStyle}>
          <strong>Temporary Jira error ({data.issueKey})</strong>
          <p>{data.message}</p>
          <button type="button" onClick={loadSummary}>
            Retry
          </button>
        </div>
      </div>
    );
  }

  const updatedLabel = data.updated
    ? new Date(data.updated).toLocaleString()
    : 'Not available';

  return (
    <div style={containerStyle}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
        <div>
          <strong>{data.issueKey}</strong> · Supported rules: <strong>{data.rowCount ?? 0}</strong>
        </div>
        <button type="button" onClick={loadSummary} disabled={state.loading}>
          {state.loading ? 'Refreshing...' : 'Refresh'}
        </button>
      </div>
      <div style={{ fontSize: '12px', color: '#5E6C84', marginBottom: '10px' }}>
        Issue updated: {updatedLabel}
      </div>

      {(!data.hasSection || data.rowCount === 0) && (
        <div style={cardStyle}>
          <strong>No acceptance checks found in description</strong>
          <p style={{ margin: '6px 0' }}>
            Paste this block into the Jira issue description and save to track rules:
          </p>
          <pre style={preStyle}>{SAMPLE_BLOCK}</pre>
        </div>
      )}
    </div>
  );
}

export default App;
