import React from "react";

/**
 * A recoverable surface for a render error (TASKS.md §T84).
 *
 * ## Why this file is a class component in an all-function-component app
 *
 * React error boundaries can **only** be class components: `getDerivedStateFromError` /
 * `componentDidCatch` have no hook equivalent (`react` ships no `useErrorBoundary`, and this
 * repo has no error-boundary dependency). `src/` was 100% function components before this file,
 * so this is the one deliberate exception, and it is the whole of it — every other component is
 * unchanged.
 *
 * ## What it fixes, measured
 *
 * The 2026-11-20 report was *"Pressing scan made the page white"*. The cause was a render throw
 * (`sortPlatformScanStates(undefined)` → `TypeError: states is not iterable`, from a
 * `setScanProgress()` that forgot `platforms`). With no boundary, React 19 **unmounts the whole
 * tree**: Chromium measured `#root` going from 2,221 characters of text to **0**, with the
 * console showing one `n is not iterable` and nothing else. A reload was the only way back.
 *
 * A boundary does not stop that throw — §T84's sanitiser does that — but it is the safety net
 * for the *next* one: the user gets a sentence, the error, and one button that reloads.
 *
 * ## Deliberate choices
 *
 * - **Words, plus the error.** §T33's rule: a state that matters must be readable, not inferred.
 *   The message says what happened; the `details` block carries the stack for a bug report.
 * - **Reload, not only "reset".** A blank page here means the React tree is gone; re-rendering
 *   children from a stale state is what threw. `window.location.reload()` is the only action
 *   guaranteed to produce a working page, and it is the one the user already performed by hand.
 * - **A "Try again" too**, because not every render error is deterministic, and it costs one
 *   `setState`.
 * - **It logs.** `console.error` with a `[ui]` prefix, so the failure is greppable next to the
 *   `[scan]` lines `scanRequest.ts` writes — §T84 forbids a silent failure.
 */
interface ErrorBoundaryProps {
  children: React.ReactNode;
  /** Shown above the error; lets the same boundary wrap another subtree. */
  label?: string;
}

interface ErrorBoundaryState {
  error: Error | null;
  /** The React component stack, when React supplied one. */
  componentStack: string;
}

/**
 * The class base, with its inherited members declared.
 *
 * `react@19.3` in this image ships **no type declarations** (no `types` field in its
 * `package.json`, no `react.d.ts`, and no `@types/react` in `package-lock.json`) — so
 * `React.Component` resolves to `any`, and every existing component type-checks only because
 * it uses `React.FC` / `React.ReactNode` in *type* positions, which degrade harmlessly.
 * `extends React.Component<…>` needs a real value, and `any` there means the compiler cannot
 * see `this.props` / `this.setState`, which is what `tsc` reported.
 *
 * This alias is the smallest honest fix: it keeps the real `React.Component` at runtime and
 * states the three inherited members this component uses, so `tsc` checks the class instead of
 * being blinded by `any`. It is scoped to this file; adding `@types/react` is a dependency
 * change, and §T84 was told not to make one.
 */
type ComponentBase = new (props: ErrorBoundaryProps) => {
  props: ErrorBoundaryProps;
  state: ErrorBoundaryState;
  setState: (next: Partial<ErrorBoundaryState> | ((prev: ErrorBoundaryState) => Partial<ErrorBoundaryState>)) => void;
};
const ComponentBase: ComponentBase = React.Component as unknown as ComponentBase;

export class ErrorBoundary extends ComponentBase {
  state: ErrorBoundaryState = { error: null, componentStack: "" };

  /**
   * React calls this when a descendant throws during render, and re-renders this component with
   * the merged state. Nothing here re-throws: the boundary's whole job is to stay mounted.
   */
  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    // Never silent (§T84 acceptance e): one greppable line, with the component stack that
    // makes a report actionable.
    console.error(
      `[ui] render error caught by ErrorBoundary: ${error?.message ?? String(error)}`,
      info?.componentStack ?? ""
    );
    this.setState({ componentStack: info?.componentStack ?? "" });
  }

  /** Re-render the children. Enough for a non-deterministic throw; useless for a firm one. */
  private handleTryAgain = (): void => {
    this.setState({ error: null, componentStack: "" });
  };

  /** The action that always works, and the one the user was doing by hand. */
  private handleReload = (): void => {
    window.location.reload();
  };

  render(): React.ReactNode {
    const { error, componentStack } = this.state;
    if (!error) return this.props.children;

    const label = this.props.label ?? "The app";
    return (
      <div
        role="alert"
        // Same surface vocabulary as the rest of the app (`#121622` panel on `#0b0e15`), so a
        // crash does not look like a different product.
        className="min-h-screen w-full bg-[#0b0e15] text-slate-200 flex items-center justify-center p-6"
      >
        <div className="w-full max-w-2xl bg-[#121622] border border-[#22293b] rounded-2xl p-6 shadow-lg shadow-black/20">
          <h1 className="text-base font-bold text-rose-300">
            {label} hit an error and stopped rendering
          </h1>
          <p className="mt-2 text-sm text-slate-400">
            This screen is shown instead of a blank page. Nothing was lost — this is the
            interface failing to draw, not the data.
          </p>
          <p className="mt-3 text-xs text-slate-300 font-mono break-words bg-[#0c0f17] border border-[#1e2536] rounded-lg px-3 py-2">
            {error.message || String(error)}
          </p>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              id="btn-error-reload"
              onClick={this.handleReload}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white shadow-md shadow-blue-900/30 active:scale-95 transition-all"
            >
              Reload the page
            </button>
            <button
              type="button"
              id="btn-error-retry"
              onClick={this.handleTryAgain}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-[#0c0f17] border border-[#2a3348] text-slate-300 hover:text-slate-100 hover:bg-[#161b2a] transition-colors"
            >
              Try again without reloading
            </button>
          </div>

          {(componentStack || error.stack) && (
            <details className="mt-4">
              <summary className="text-xs text-slate-400 cursor-pointer hover:text-slate-200">
                Show the technical detail
              </summary>
              <pre className="mt-2 max-h-64 overflow-auto text-[11px] leading-relaxed text-slate-400 bg-[#0c0f17] border border-[#1e2536] rounded-lg p-3 whitespace-pre-wrap">
                {error.stack ?? ""}
                {componentStack ? `\n\nComponent stack:${componentStack}` : ""}
              </pre>
            </details>
          )}
        </div>
      </div>
    );
  }
}

export default ErrorBoundary;