import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { tr } from '../lib/i18n';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    let readable = error.message;
    try {
      const parsed = JSON.parse(error.message) as { error?: string };
      if (parsed?.error) readable = parsed.error;
    } catch {
      // Not JSON
    }
    return { hasError: true, message: readable };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#0B0D11] text-zinc-100 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-[#141821] border border-[#262B38] rounded-xl p-6 space-y-4">
            <div className="flex items-center gap-3 text-amber-400">
              <AlertTriangle className="w-6 h-6 shrink-0" />
              <h2 className="text-lg font-semibold text-zinc-100">
                {tr('Si è verificato un problema imprevisto', 'An unexpected error occurred')}
              </h2>
            </div>
            <p className="text-sm text-zinc-400 leading-relaxed">
              {this.state.message ||
                tr('Errore di comunicazione con il database cloud.', 'Error communicating with the cloud database.')}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-amber-500 text-zinc-950 font-semibold text-sm hover:bg-amber-400 transition-colors cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              {tr('Ricarica l’applicazione', 'Reload app')}
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
