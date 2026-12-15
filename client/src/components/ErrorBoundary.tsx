import { Component, type ErrorInfo, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';

const CRASH_JOKES = [
  "Looks like this page had a flash crash. Good thing your money didn't.",
  'This view hit a circuit breaker. Your balances are still safe.',
  'Temporarily out of balance — unlike your ledger.',
  'Unexpected dip! Give it a quick bounce back.',
];

function pickJoke(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return CRASH_JOKES[Math.abs(hash) % CRASH_JOKES.length];
}

export interface ErrorBoundaryProps {
  children: ReactNode;
  scope?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || 'An unexpected rendering error occurred.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[meridian-error-boundary]', error, info.componentStack);
  }

  private handleReset = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const joke = pickJoke(`${this.props.scope ?? 'app'}:${this.state.errorMessage}`);

    return (
      <div className="pin-gate" role="alert">
        <div className="card" style={{ maxWidth: 420, width: '100%' }}>
          <div className="card-body stack-md" style={{ textAlign: 'center', alignItems: 'center' }}>
            <div className="stack-xs">
              <span className="font-display" style={{ fontSize: '1.35rem' }}>
                Meridian
              </span>
              <h2 className="card-title" style={{ marginTop: 4 }}>
                {joke}
              </h2>
              <p className="card-subtitle">
                Something interrupted this view, but your financial data is untouched.
              </p>
            </div>

            <div className="row-sm row-wrap" style={{ justifyContent: 'center' }}>
              <button type="button" className="btn btn-primary btn-sm" onClick={this.handleReset}>
                <RefreshCw size={14} />
                <span>Try Again</span>
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => window.location.reload()}
              >
                Reload App
              </button>
            </div>

            <details style={{ width: '100%', textAlign: 'left', fontSize: '0.78rem' }}>
              <summary className="text-muted" style={{ cursor: 'pointer' }}>
                Technical details
              </summary>
              <pre
                className="text-secondary"
                style={{
                  marginTop: 8,
                  padding: 10,
                  borderRadius: 'var(--radius-sm)',
                  backgroundColor: 'var(--bg-subtle)',
                  border: '1px solid var(--border-hairline)',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                }}
              >
                {this.state.errorMessage}
              </pre>
            </details>
          </div>
        </div>
      </div>
    );
  }
}
