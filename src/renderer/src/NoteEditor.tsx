import { useEffect, useRef, type MutableRefObject } from 'react';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { HighlightStyle, LanguageDescription, syntaxHighlighting } from '@codemirror/language';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { drawSelection, EditorView, keymap, placeholder } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import type { Note } from './types';

const theme = EditorView.theme(
  {
    '&': { height: '100%', backgroundColor: 'var(--bg)', color: 'var(--text)', fontSize: '12.5px' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { fontFamily: '"Cascadia Mono", Consolas, monospace', lineHeight: '1.55', overflow: 'auto' },
    '.cm-content': { padding: '10px 0', caretColor: '#e5e9ef' },
    '.cm-line': { padding: '0 12px' },
    '.cm-cursor': { borderLeftColor: '#e5e9ef' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: '#34404a !important' },
    '.cm-placeholder': { color: 'var(--faint)' }
  },
  { dark: true }
);

const highlight = HighlightStyle.define([
  { tag: t.heading, color: '#e5e9ef', fontWeight: '700' },
  { tag: [t.strong], fontWeight: '700', color: '#e5e9ef' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: [t.link, t.url], color: '#8fb8d8' },
  { tag: [t.quote], color: 'var(--dim)' },
  { tag: [t.processingInstruction, t.contentSeparator, t.meta], color: 'var(--faint)' },
  { tag: t.monospace, color: '#cfb98f' },
  { tag: [t.keyword, t.operatorKeyword, t.controlKeyword, t.modifier], color: '#c49bd8' },
  { tag: [t.string, t.special(t.string), t.regexp], color: '#a5c98a' },
  { tag: [t.number, t.bool, t.null, t.atom], color: '#e0a170' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--faint)', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#8fb8d8' },
  { tag: [t.typeName, t.className, t.namespace], color: '#8fd0bd' },
  { tag: [t.propertyName, t.attributeName], color: '#b6c4d6' },
  { tag: [t.tagName], color: '#e5675e' },
  { tag: t.invalid, color: '#e5675e' }
]);

const md = markdown({ codeLanguages: languages });

/** Markdown unless the note names another language, which loads on demand. */
async function languageFor(name: string | undefined): Promise<Extension> {
  if (!name || /^(md|markdown)$/i.test(name)) return md;
  const found = LanguageDescription.matchLanguageName(languages, name, true);
  return found ? await found.load() : md;
}

type Props = {
  note: Note;
  onChange: (text: string) => void;
  viewRef: MutableRefObject<EditorView | null>;
};

/** One editor for every tab; each tab keeps its own state, so undo and cursor survive switching tabs. */
export function NoteEditor({ note, onChange, viewRef }: Props): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null);
  const states = useRef(new Map<string, EditorState>());
  const lang = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const shownId = useRef<string | null>(null);

  const makeState = (n: Note) =>
    EditorState.create({
      doc: n.text,
      extensions: [
        history(),
        drawSelection(),
        EditorView.lineWrapping,
        keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
        lang.current.of(md),
        syntaxHighlighting(highlight),
        theme,
        placeholder('Empty. Type here, or ask Claude to put text in your notes.'),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) onChangeRef.current(u.state.doc.toString());
        })
      ]
    });

  useEffect(() => {
    const view = new EditorView({ parent: hostRef.current! });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [viewRef]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (shownId.current !== note.id) {
      if (shownId.current) states.current.set(shownId.current, view.state);
      view.setState(states.current.get(note.id) ?? makeState(note));
      shownId.current = note.id;
    }
    // A session rewrote this tab.
    if (view.state.doc.toString() !== note.text) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: note.text } });
    }
    let stale = false;
    void languageFor(note.language).then((ext) => {
      if (!stale && shownId.current === note.id) view.dispatch({ effects: lang.current.reconfigure(ext) });
    });
    return () => {
      stale = true;
    };
  }, [note.id, note.text, note.language, viewRef]);

  return <div className="notes-editor" ref={hostRef} />;
}
