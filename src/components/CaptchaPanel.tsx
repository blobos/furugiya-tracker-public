import React from 'react';
import { ShieldAlert, ExternalLink, CheckCircle2, XCircle, X, Info } from 'lucide-react';
import { PendingCaptcha } from '../types';

interface CaptchaPanelProps {
  pending: PendingCaptcha;
  /** noVNC URL of the live browser the scan is running on (from /api/scan/status). */
  vncUrl: string;
  /** X display the headed browser was launched on (":99" = Xvfb, ":1" = real desktop). */
  display?: string;
  onAck: (token: string) => void;
  onCancel: () => void;
  onClose: () => void;
}

/**
 * Human-in-the-loop solve surface: embeds the *real* Playwright browser (via
 * noVNC) so the human solves the anti-bot challenge on the very session the scan
 * is using. The solved cookies persist in python_app/data/browser_profile, so the
 * fix survives later scans.
 *
 * Honest limits: only an interactive `challenge` can be solved here — a hard
 * `access_denied` WAF block (this host's IP) needs PROXY_URL. The noVNC session
 * grants full control of the display, which is why the backend keeps it on
 * localhost (see python_app/vnc.sh).
 */
export const CaptchaPanel: React.FC<CaptchaPanelProps> = ({
  pending,
  vncUrl,
  display,
  onAck,
  onCancel,
  onClose
}) => {
  const targetUrl = pending.challenge_url || pending.url;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-200"
      role="dialog"
      aria-modal="true"
      aria-label="Solve anti-bot challenge"
    >
      <div className="w-full max-w-5xl max-h-[95vh] flex flex-col bg-[#121622] border border-[#22293b] rounded-2xl shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-4 py-3 border-b border-[#1f2638]">
          <div className="flex items-start gap-3">
            <ShieldAlert className="w-5 h-5 text-amber-400 mt-0.5 shrink-0" />
            <div>
              <h3 className="text-sm font-semibold text-amber-300">
                Solve the CAPTCHA on {pending.platform} in the live browser
              </h3>
              <p className="text-[11px] text-slate-400 mt-0.5 break-all">
                This is the scan's own browser{display ? ` (DISPLAY ${display})` : ''}. Complete the
                challenge here, then click "I'm Done — Resume".
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            title="Hide panel (the scan keeps waiting)"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#1b2130] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* The live browser */}
        <div className="flex-1 min-h-0 bg-[#0c0f17]">
          <iframe
            src={vncUrl}
            title="Live scan browser (noVNC)"
            className="w-full h-[62vh] border-0"
            allow="clipboard-read; clipboard-write"
          />
        </div>

        {/* Controls */}
        <div className="px-4 py-3 border-t border-[#1f2638] space-y-2">
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={() => onAck(pending.token)}
              className="px-3 py-2 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-black shadow transition-colors flex items-center justify-center gap-2"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              I'm Done — Resume
            </button>
            <a
              href={vncUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-2 rounded-lg text-xs font-semibold bg-[#0c0f17] border border-[#2a3348] text-slate-200 hover:bg-[#161b2a] transition-colors flex items-center justify-center gap-2"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Open in new tab ↗
            </a>
            <button
              type="button"
              onClick={onCancel}
              title="Stop waiting and skip this target"
              className="px-3 py-2 rounded-lg text-xs font-semibold bg-[#0c0f17] border border-rose-500/40 text-rose-300 hover:bg-rose-500/10 transition-colors flex items-center justify-center gap-2"
            >
              <XCircle className="w-3.5 h-3.5" />
              Give up / Cancel
            </button>
            {targetUrl && (
              <a
                href={targetUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[11px] text-slate-400 hover:text-slate-200 truncate sm:ml-auto"
              >
                challenge page ↗
              </a>
            )}
          </div>
          <p className="text-[11px] text-slate-500 flex items-start gap-1.5">
            <Info className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            <span>
              If the panel stays empty the VNC stack is not running — start it with
              <code className="mx-1 px-1 rounded bg-[#0c0f17] border border-[#1e2536] text-slate-300">bash python_app/vnc.sh</code>
              and set <code className="mx-1 px-1 rounded bg-[#0c0f17] border border-[#1e2536] text-slate-300">VNC_URL</code>
              when you reach this dashboard through a port forward. A hard "Access Denied" block is a
              server-side IP ban and cannot be solved here (configure <code>PROXY_URL</code> instead).
            </span>
          </p>
        </div>
      </div>
    </div>
  );
};