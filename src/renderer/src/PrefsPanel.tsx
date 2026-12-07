import { useEffect, useState } from 'react';
import { outputDevices, playSound, SOUNDS } from './sounds';
import type { PermissionMode, Prefs, SoundEvent } from './types';

export const PERMISSION_MODES: Array<{ id: PermissionMode; label: string; detail: string }> = [
  { id: 'manual', label: 'Ask before acting', detail: 'Claude asks before editing files or running commands.' },
  { id: 'acceptEdits', label: 'Accept edits', detail: 'File edits in the project go through; commands still ask.' },
  {
    id: 'auto',
    label: 'Auto',
    detail: 'A classifier approves routine actions and blocks risky ones. Pauses to ask after repeated blocks.'
  },
  {
    id: 'bypassPermissions',
    label: 'Bypass all checks',
    detail: 'No prompts and no safety checks (--dangerously-skip-permissions). Deny rules and hooks still apply.'
  },
  { id: 'plan', label: 'Plan only', detail: 'Claude reads and plans but changes nothing.' }
];

type Page = 'claude' | 'display' | 'sounds' | 'unreal';

const PAGES: Array<[Page, string]> = [
  ['claude', 'Claude'],
  ['display', 'Display'],
  ['sounds', 'Sounds'],
  ['unreal', 'Unreal']
];

const REMINDER_INTERVALS: Array<[number, string]> = [
  [20, 'Every 20 s'],
  [30, 'Every 30 s'],
  [60, 'Every minute'],
  [120, 'Every 2 min'],
  [300, 'Every 5 min']
];

const COORDINATION: Array<[keyof Prefs['coordination'], string]> = [
  ['enabled', 'Coordinate Unreal builds between sessions'],
  ['insights', 'Insights traces are perf-sensitive'],
  ['gameRuns', 'Game, PIE and benchmark runs are perf-sensitive'],
  ['editorBlocksBuilds', "Builds wait while another project's Unreal Editor is open"],
  ['agentLocks', 'Let sessions claim the perf lock themselves'],
  ['closeHung', 'Close Unreal processes that hang (5 min not responding, or a -Cmd run idle 20 min)']
];

const EVENTS: Array<{ id: SoundEvent; label: string }> = [
  { id: 'question', label: 'Claude asks a question' },
  { id: 'finished', label: 'Claude finishes' },
  { id: 'stopped', label: 'Claude stops for another reason' }
];

export function PermissionChoice({
  value,
  onChange
}: {
  value: PermissionMode;
  onChange: (m: PermissionMode) => void;
}): JSX.Element {
  return (
    <div className="mode-list" role="radiogroup">
      {PERMISSION_MODES.map((m) => (
        <label key={m.id} className={`mode${value === m.id ? ' on' : ''}`}>
          <input type="radio" name="permission-mode" checked={value === m.id} onChange={() => onChange(m.id)} />
          <span className="mode-text">
            <span className="mode-label">{m.label}</span>
            <span className="mode-detail">{m.detail}</span>
          </span>
        </label>
      ))}
    </div>
  );
}

export function FirstRun({ onDone }: { onDone: (mode: PermissionMode) => void }): JSX.Element {
  const [mode, setMode] = useState<PermissionMode>('manual');
  return (
    <div className="overlay">
      <div className="dialog">
        <h2 className="dialog-title">How should Claude handle permissions?</h2>
        <PermissionChoice value={mode} onChange={setMode} />
        <div className="dialog-foot">
          <span className="dialog-note">Change it later in Preferences.</span>
          <button className="queue-button queue-primary" onClick={() => onDone(mode)}>
            Continue
          </button>
        </div>
      </div>
    </div>
  );
}

export function PrefsPanel({
  prefs,
  onChange,
  onClose
}: {
  prefs: Prefs;
  onChange: (p: Prefs) => void;
  onClose: () => void;
}): JSX.Element {
  const [devices, setDevices] = useState<Array<{ id: string; label: string }>>([]);

  const [version, setVersion] = useState('');
  const [page, setPage] = useState<Page>('claude');

  useEffect(() => {
    void outputDevices().then(setDevices);
    void window.clod.version().then(setVersion);
  }, []);

  const setSound = (event: SoundEvent, patch: Partial<Prefs['sounds'][SoundEvent]>) =>
    onChange({ ...prefs, sounds: { ...prefs.sounds, [event]: { ...prefs.sounds[event], ...patch } } });

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div
        className="dialog prefs-dialog"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
        }}
      >
        <nav className="prefs-nav">
          <h2 className="dialog-title">Preferences</h2>
          {PAGES.map(([key, text]) => (
            <button key={key} className={`prefs-tab${page === key ? ' on' : ''}`} onClick={() => setPage(key)}>
              {text}
            </button>
          ))}
          <span className="dialog-note prefs-version">Clod {version}</span>
        </nav>
        <div className="prefs-page">
          {page === 'claude' && (
            <section className="pref-section">
              <PermissionChoice
                value={prefs.permissionMode ?? 'manual'}
                onChange={(m) => onChange({ ...prefs, permissionMode: m })}
              />
              <div className="pref-row">
                <label className="pref-check">
                  <input
                    type="checkbox"
                    checked={prefs.hideFeedbackSurvey}
                    onChange={(e) => onChange({ ...prefs, hideFeedbackSurvey: e.target.checked })}
                  />
                  Hide Claude's feedback survey
                </label>
              </div>
              <p className="dialog-note">Applies to sessions started after the change.</p>
            </section>
          )}

          {page === 'display' && (
            <section className="pref-section">
              <div className="pref-row">
                <label className="pref-check">
                  <input
                    type="checkbox"
                    checked={prefs.showElapsed}
                    onChange={(e) => onChange({ ...prefs, showElapsed: e.target.checked })}
                  />
                  Show elapsed time
                </label>
              </div>
              <div className="pref-row">
                <label className="pref-check">
                  <input
                    type="checkbox"
                    checked={prefs.showTokens}
                    onChange={(e) => onChange({ ...prefs, showTokens: e.target.checked })}
                  />
                  Show output tokens
                </label>
              </div>
              <div className="pref-row">
                <label className="pref-check">
                  <input
                    type="checkbox"
                    checked={prefs.copyOnSelect}
                    onChange={(e) => onChange({ ...prefs, copyOnSelect: e.target.checked })}
                  />
                  Copy terminal text when you select it
                </label>
              </div>
              <div className="pref-row">
                <label className="pref-check">
                  <input
                    type="checkbox"
                    checked={prefs.tidyCopy}
                    onChange={(e) => onChange({ ...prefs, tidyCopy: e.target.checked })}
                  />
                  Tidy copied text: join wrapped lines, drop padding (Ctrl+Shift+C copies as shown)
                </label>
              </div>
              <div className="pref-row">
                <label className="pref-check">
                  <input
                    type="checkbox"
                    checked={prefs.confirmLinks}
                    onChange={(e) => onChange({ ...prefs, confirmLinks: e.target.checked })}
                  />
                  Ask before opening web links
                </label>
              </div>
              <div className="pref-row">
                <label className="pref-check">
                  <input
                    type="checkbox"
                    checked={prefs.keepStarred}
                    onChange={(e) => onChange({ ...prefs, keepStarred: e.target.checked })}
                  />
                  Keep starred sessions open until you unstar them
                </label>
              </div>
              <div className="pref-row">
                <label className="pref-check">
                  <input
                    type="checkbox"
                    checked={prefs.continueLists}
                    onChange={(e) => onChange({ ...prefs, continueLists: e.target.checked })}
                  />
                  Continue numbered and bulleted lists on Shift+Enter
                </label>
              </div>
              <div className="pref-row">
                <label className="pref-check">
                  <input
                    type="checkbox"
                    checked={prefs.pinPrompt}
                    onChange={(e) => onChange({ ...prefs, pinPrompt: e.target.checked })}
                  />
                  Pin the prompt you are reading the reply to at the top of the terminal
                </label>
              </div>
              <div className="pref-row">
                <label className="pref-check" title="Claude's fullscreen view keeps only the current screen in the terminal, so Ctrl+F and Alt+PgUp cannot reach anything above it. Applies to sessions started after the change">
                  <input
                    type="checkbox"
                    checked={prefs.classicTui}
                    onChange={(e) => onChange({ ...prefs, classicTui: e.target.checked })}
                  />
                  Keep all output in the terminal's scrollback, so Ctrl+F can search it
                </label>
              </div>
              <div className="pref-row">
                <label className="pref-check">
                  <input
                    type="checkbox"
                    checked={prefs.boostPriority}
                    onChange={(e) => onChange({ ...prefs, boostPriority: e.target.checked })}
                  />
                  Keep typing responsive under load (runs Claude above normal priority)
                </label>
              </div>
              <div className="pref-row">
                <label className="pref-check">
                  <input
                    type="checkbox"
                    checked={prefs.checkUpdates}
                    onChange={(e) => onChange({ ...prefs, checkUpdates: e.target.checked })}
                  />
                  Tell me when a new version of Clod is on GitHub
                </label>
              </div>
            </section>
          )}

          {page === 'sounds' && (
            <section className="pref-section">
              {EVENTS.map((ev) => (
                <div className="pref-row" key={ev.id}>
                  <label className="pref-check">
                    <input
                      type="checkbox"
                      checked={prefs.sounds[ev.id].enabled}
                      onChange={(e) => setSound(ev.id, { enabled: e.target.checked })}
                    />
                    {ev.label}
                  </label>
                  <select
                    className="queue-select pref-select"
                    value={prefs.sounds[ev.id].sound}
                    disabled={!prefs.sounds[ev.id].enabled}
                    onChange={(e) => {
                      setSound(ev.id, { sound: e.target.value });
                      void playSound(e.target.value, prefs);
                    }}
                  >
                    {Object.entries(SOUNDS).map(([id, s]) => (
                      <option key={id} value={id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                  <button
                    className="pref-play"
                    title="Play"
                    onClick={() => void playSound(prefs.sounds[ev.id].sound, prefs)}
                  >
                    <svg viewBox="0 0 12 12" width="10" height="10">
                      <path d="M3 2l7 4-7 4z" fill="currentColor" />
                    </svg>
                  </button>
                </div>
              ))}

              <div className="pref-row">
                <label className="pref-check">
                  <input
                    type="checkbox"
                    checked={prefs.reminder.enabled}
                    onChange={(e) => onChange({ ...prefs, reminder: { ...prefs.reminder, enabled: e.target.checked } })}
                  />
                  Repeat until you look at the session
                </label>
                <select
                  className="queue-select pref-select"
                  value={prefs.reminder.intervalSec}
                  disabled={!prefs.reminder.enabled}
                  onChange={(e) =>
                    onChange({ ...prefs, reminder: { ...prefs.reminder, intervalSec: Number(e.target.value) } })
                  }
                >
                  {REMINDER_INTERVALS.map(([sec, text]) => (
                    <option key={sec} value={sec}>
                      {text}
                    </option>
                  ))}
                </select>
                <span className="pref-play-spacer" />
              </div>

              <div className="pref-row">
                <label className="pref-check">
                  <input
                    type="checkbox"
                    checked={prefs.flashScreen}
                    onChange={(e) => onChange({ ...prefs, flashScreen: e.target.checked })}
                  />
                  Flash the window with each sound
                </label>
              </div>

              <div className="pref-row">
                <span className="pref-label">Volume</span>
                <input
                  className="pref-range"
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={prefs.volume}
                  onChange={(e) => onChange({ ...prefs, volume: Number(e.target.value) })}
                  onMouseUp={() => void playSound(prefs.sounds.finished.sound, prefs)}
                />
                <span className="pref-value">{Math.round(prefs.volume * 100)}%</span>
              </div>

              <div className="pref-row">
                <span className="pref-label">Output</span>
                <select
                  className="queue-select pref-select"
                  value={prefs.outputDevice}
                  onChange={(e) => {
                    const next = { ...prefs, outputDevice: e.target.value };
                    onChange(next);
                    void playSound(prefs.sounds.finished.sound, next);
                  }}
                >
                  {devices.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>
            </section>
          )}

          {page === 'unreal' && (
            <section className="pref-section">
              {COORDINATION.map(([key, text]) => (
                <div className="pref-row" key={key}>
                  <label className="pref-check">
                    <input
                      type="checkbox"
                      checked={prefs.coordination[key]}
                      disabled={key !== 'enabled' && !prefs.coordination.enabled}
                      onChange={(e) =>
                        onChange({ ...prefs, coordination: { ...prefs.coordination, [key]: e.target.checked } })
                      }
                    />
                    {text}
                  </label>
                </div>
              ))}
              <p className="dialog-note">Builds always take turns. Held commands wait in their session and show why.</p>
            </section>
          )}

          <div className="dialog-foot">
            <span />
            <button className="queue-button queue-primary" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
