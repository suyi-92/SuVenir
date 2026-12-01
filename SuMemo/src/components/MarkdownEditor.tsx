import React from 'react';
import { InputRule, wrappingInputRule, type Editor } from '@tiptap/core';
import Highlight from '@tiptap/extension-highlight';
import Image from '@tiptap/extension-image';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import { TextSelection } from '@tiptap/pm/state';
import { BubbleMenu, EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Bold, CheckSquare, Code, Highlighter, Italic, Strikethrough } from 'lucide-react';
import { isImeComposingEvent, Tooltip } from '@sukit/primitives';
import { docToMarkdown, isTaskCheckboxToggleOnly, markdownToDoc } from '../lib/markdownCodec.ts';

export interface MarkdownEditorHandle {
  focusStart: () => void;
  focusEnd: () => void;
  insertOrToggleTaskLine: () => void;
}

export interface MarkdownEditorProps {
  itemId: string;
  value: string;
  placeholder?: string;
  readOnly?: boolean;
  compact?: boolean;
  ariaLabel?: string;
  onChange: (nextMarkdown: string, immediate?: boolean) => void;
  onBlur?: (latestMarkdown: string) => void;
  onEscapeWhenEmpty?: () => void;
}

/**
 * Compresses a pasted or dropped clipboard image into a crisp, lightweight WebP/PNG data URL
 * (max 1200px wide) so screenshots paste instantaneously and render offline in both Tauri and Web.
 */
async function compressImageFileToDataUrl(file: File): Promise<string> {
  const bitmapUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new window.Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = bitmapUrl;
    });
    const maxW = 1200;
    const scale = img.naturalWidth > maxW ? maxW / img.naturalWidth : 1;
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D unavailable');
    }
    ctx.drawImage(img, 0, 0, w, h);
    const webp = canvas.toDataURL('image/webp', 0.86);
    if (webp.startsWith('data:image/webp')) return webp;
    return canvas.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(bitmapUrl);
  }
}

/**
 * Extended TaskItem supporting:
 * 1) `[] `, `[ ] `, `[x] `, and `- [ ] ` at the start of any paragraph;
 * 2) Typing `[ ] ` / `[] ` / `[x] ` right after `- ` has already converted the line into a bullet item!
 */
const SuMemoTaskItem = TaskItem.extend({
  addInputRules() {
    return [
      new InputRule({
        find: /^\[([ xX]?)\]\s$/,
        handler: ({ state, range, match, chain }) => {
          const checked = match[1]?.toLowerCase() === 'x';
          const $from = state.doc.resolve(range.from);
          let insideBulletItem = false;
          for (let d = $from.depth; d > 0; d -= 1) {
            if ($from.node(d).type.name === 'listItem') {
              insideBulletItem = true;
              break;
            }
          }
          if (!insideBulletItem) return null;
          chain()
            .deleteRange(range)
            .toggleTaskList()
            .updateAttributes(this.name, { checked })
            .run();
        },
      }),
      wrappingInputRule({
        find: /^\s*(?:[-*]\s+)?\[([ xX]?)\]\s$/,
        type: this.type,
        getAttributes: (match) => ({
          checked: match[1]?.toLowerCase() === 'x',
        }),
      }),
    ];
  },
});

export const MarkdownEditor = React.forwardRef<MarkdownEditorHandle, MarkdownEditorProps>(
  function MarkdownEditor(
    {
      itemId,
      value,
      placeholder = '开始书写，支持 - 列表、[] 待办、# 标题、**加粗** 与粘贴截图…',
      readOnly = false,
      compact = false,
      ariaLabel = '正文内容',
      onChange,
      onBlur,
      onEscapeWhenEmpty,
    },
    ref,
  ) {
    const initialDoc = React.useMemo(() => markdownToDoc(value), []);
    const initialNormalizedMd = React.useMemo(() => docToMarkdown(initialDoc), [initialDoc]);

    const lastKnownMdRef = React.useRef<string>(value);
    const lastNormalizedMdRef = React.useRef<string>(initialNormalizedMd);
    const userDirtyRef = React.useRef(false);
    const composingRef = React.useRef(false);
    const replayingTextRef = React.useRef(false);
    const suppressNextInsertParagraphRef = React.useRef(false);
    const editorInstanceRef = React.useRef<Editor | null>(null);
    const callbacksRef = React.useRef({ onChange, onBlur, onEscapeWhenEmpty, readOnly });
    callbacksRef.current = { onChange, onBlur, onEscapeWhenEmpty, readOnly };

    const editor = useEditor({
      editable: !readOnly,
      extensions: [
        StarterKit.configure({
          heading: { levels: [1, 2, 3] },
        }),
        TaskList,
        SuMemoTaskItem.configure({
          nested: true,
          a11y: {
            checkboxLabel: (node, checked) =>
              `${checked ? '已完成' : '待办'}：${node.textContent || '待办子项'}`,
          },
        }),
        Highlight.configure({
          multicolor: false,
        }),
        Link.configure({
          openOnClick: false,
          autolink: true,
          linkOnPaste: true,
        }),
        Image.configure({
          inline: false,
          allowBase64: true,
        }),
        Placeholder.configure({
          placeholder,
        }),
      ],
      content: initialDoc,
      editorProps: {
        attributes: {
          class: compact ? 'sm-md-prose sm-md-prose-compact' : 'sm-md-prose',
          role: 'textbox',
          'aria-multiline': 'true',
          'aria-label': ariaLabel,
          'aria-readonly': readOnly ? 'true' : 'false',
          spellcheck: 'false',
        },
        handleTextInput: (view, from, to, text) => {
          if (replayingTextRef.current || view.composing || composingRef.current) {
            return false;
          }
          const chars = Array.from(text);
          if (chars.length <= 1) {
            return false;
          }
          if (chars.length > 500) {
            view.dispatch(view.state.tr.insertText(text, from, to).scrollIntoView());
            return true;
          }
          replayingTextRef.current = true;
          try {
            if (from !== to) {
              view.dispatch(view.state.tr.delete(from, to));
            } else if (view.state.selection.from !== from || view.state.selection.to !== to) {
              const clamped = Math.max(0, Math.min(from, view.state.doc.content.size));
              view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, clamped)));
            }
            for (const ch of chars) {
              if (ch === '\r') continue;
              if (ch === '\n') {
                editorInstanceRef.current?.commands.enter();
                continue;
              }
              const pos = view.state.selection.from;
              const end = view.state.selection.to;
              const handled = view.someProp('handleTextInput', (fn) =>
                Boolean(fn(view, pos, end, ch, () => view.state.tr.insertText(ch, pos, end))),
              );
              if (!handled) {
                view.dispatch(view.state.tr.insertText(ch, pos, end).scrollIntoView());
              }
            }
            return true;
          } finally {
            replayingTextRef.current = false;
          }
        },
        handleDOMEvents: {
          mousedown: (_view, event) => {
            const target = event.target as HTMLElement | null;
            if (target?.closest('li[data-type="taskItem"] > label')) {
              event.preventDefault();
            }
            return false;
          },
          compositionstart: () => {
            composingRef.current = true;
            return false;
          },
          compositionend: () => {
            composingRef.current = false;
            return false;
          },
          beforeinput: (_view, event) => {
            const ie = event as InputEvent;
            if (
              suppressNextInsertParagraphRef.current &&
              (ie.inputType === 'insertParagraph' ||
                ie.inputType === 'insertLineBreak' ||
                ie.data === '\r' ||
                ie.data === '\n')
            ) {
              suppressNextInsertParagraphRef.current = false;
              event.preventDefault();
              return true;
            }
            return false;
          },
          keyup: (_view, event) => {
            if (event.key === 'Enter') {
              suppressNextInsertParagraphRef.current = false;
            }
            return false;
          },
          keydown: (_view, event) => {
            if (isImeComposingEvent(event) || composingRef.current) return false;
            suppressNextInsertParagraphRef.current = false;
            if (event.key === 'Escape' && callbacksRef.current.onEscapeWhenEmpty) {
              if (!lastNormalizedMdRef.current.trim()) {
                event.preventDefault();
                callbacksRef.current.onEscapeWhenEmpty();
                return true;
              }
            }
            return false;
          },
          paste: (view, event) => {
            if (callbacksRef.current.readOnly) return false;
            const items = Array.from(event.clipboardData?.items ?? []);
            const imageItem = items.find((it) => it.type.startsWith('image/'));
            if (!imageItem) return false;
            const file = imageItem.getAsFile();
            if (!file) return false;
            event.preventDefault();
            void compressImageFileToDataUrl(file)
              .then((dataUrl) => {
                const imgNode = view.state.schema.nodes.image?.create({
                  src: dataUrl,
                  alt: '截图',
                });
                if (imgNode) {
                  const tr = view.state.tr.replaceSelectionWith(imgNode);
                  view.dispatch(tr.scrollIntoView());
                }
              })
              .catch(() => {});
            return true;
          },
          drop: (view, event) => {
            if (callbacksRef.current.readOnly) return false;
            const files = Array.from(event.dataTransfer?.files ?? []);
            const imageFile = files.find((f) => f.type.startsWith('image/'));
            if (!imageFile) return false;
            event.preventDefault();
            void compressImageFileToDataUrl(imageFile)
              .then((dataUrl) => {
                const imgNode = view.state.schema.nodes.image?.create({
                  src: dataUrl,
                  alt: imageFile.name || '图片',
                });
                if (imgNode) {
                  const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
                  const tr =
                    pos !== undefined
                      ? view.state.tr.insert(pos, imgNode)
                      : view.state.tr.replaceSelectionWith(imgNode);
                  view.dispatch(tr.scrollIntoView());
                }
              })
              .catch(() => {});
            return true;
          },
        },
      },
      onUpdate: ({ editor: ed }) => {
        const prevMd = lastNormalizedMdRef.current;
        const md = docToMarkdown(ed.getJSON());
        if (md === prevMd) {
          return;
        }
        const immediate = isTaskCheckboxToggleOnly(prevMd, md);
        lastNormalizedMdRef.current = md;
        lastKnownMdRef.current = md;
        userDirtyRef.current = !immediate;
        callbacksRef.current.onChange(md, immediate);
      },
      onBlur: ({ editor: ed }) => {
        suppressNextInsertParagraphRef.current = false;
        if (!userDirtyRef.current) return;
        userDirtyRef.current = false;
        const md = docToMarkdown(ed.getJSON());
        lastNormalizedMdRef.current = md;
        lastKnownMdRef.current = md;
        callbacksRef.current.onBlur?.(md);
      },
    });

    editorInstanceRef.current = editor;

    React.useEffect(() => {
      if (!editor) return;
      editor.setEditable(!readOnly);
    }, [editor, readOnly]);

    // Sync external updates (e.g. cross-window BroadcastChannel / Note Card checkbox toggle)
    // ONLY when the editor is not actively focused or holding uncommitted local changes.
    React.useEffect(() => {
      if (!editor) return;
      if (value === lastKnownMdRef.current || value === lastNormalizedMdRef.current) return;
      if (editor.isFocused || composingRef.current || userDirtyRef.current) return;
      const doc = markdownToDoc(value);
      lastKnownMdRef.current = value;
      lastNormalizedMdRef.current = docToMarkdown(doc);
      editor.commands.setContent(doc, false);
    }, [editor, itemId, value]);

    React.useImperativeHandle(
      ref,
      () => ({
        focusStart: () => {
          if (!editor) return;
          editor.commands.focus('start');
          editor.view.focus();
        },
        focusEnd: () => {
          if (!editor) return;
          editor.commands.focus('end');
          editor.view.focus();
        },
        insertOrToggleTaskLine: () => {
          if (!editor || readOnly) return;
          if (editor.isActive('blockquote')) {
            editor.chain().focus().lift('blockquote').toggleTaskList().run();
            return;
          }
          if (editor.isFocused) {
            editor.chain().focus().toggleTaskList().run();
            return;
          }
          const isEmpty = !lastNormalizedMdRef.current.trim();
          if (isEmpty) {
            editor.chain().focus('end').toggleTaskList().run();
          } else {
            editor
              .chain()
              .focus('end')
              .insertContent({
                type: 'taskList',
                content: [
                  {
                    type: 'taskItem',
                    attrs: { checked: false },
                    content: [{ type: 'paragraph' }],
                  },
                ],
              })
              .focus('end')
              .run();
          }
        },
      }),
      [editor, readOnly],
    );

    return (
      <div
        className="sm-md-editor-shell"
        data-readonly={readOnly ? 'true' : undefined}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && e.defaultPrevented && !isImeComposingEvent(e.nativeEvent)) {
            suppressNextInsertParagraphRef.current = true;
          }
        }}
        onClick={(e) => {
          if (!editor || readOnly) return;
          if (e.target === e.currentTarget) {
            editor.commands.focus('end');
          }
        }}
      >
        {editor && !readOnly ? (
          <BubbleMenu
            editor={editor}
            tippyOptions={{ duration: 110, maxWidth: 'none' }}
            shouldShow={({ editor: ed, state }) => {
              const { empty } = state.selection;
              if (empty) return false;
              if (ed.isActive('codeBlock') || ed.isActive('image')) return false;
              return true;
            }}
          >
            <div className="sm-md-bubble" role="toolbar" aria-label="文本格式">
              <Tooltip content="加粗 (Ctrl+B)" side="top" sideOffset={8}>
                <button
                  type="button"
                  className="sm-md-bubble-btn"
                  data-active={editor.isActive('bold') ? 'true' : undefined}
                  aria-label="加粗"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor.chain().focus().toggleBold().run()}
                >
                  <Bold size={13} strokeWidth={2.1} />
                </button>
              </Tooltip>
              <Tooltip content="斜体 (Ctrl+I)" side="top" sideOffset={8}>
                <button
                  type="button"
                  className="sm-md-bubble-btn"
                  data-active={editor.isActive('italic') ? 'true' : undefined}
                  aria-label="斜体"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor.chain().focus().toggleItalic().run()}
                >
                  <Italic size={13} strokeWidth={2} />
                </button>
              </Tooltip>
              <Tooltip content="荧光高亮" side="top" sideOffset={8}>
                <button
                  type="button"
                  className="sm-md-bubble-btn"
                  data-active={editor.isActive('highlight') ? 'true' : undefined}
                  aria-label="荧光高亮"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor.chain().focus().toggleHighlight().run()}
                >
                  <Highlighter size={13} strokeWidth={1.9} />
                </button>
              </Tooltip>
              <Tooltip content="行内代码 (Ctrl+E)" side="top" sideOffset={8}>
                <button
                  type="button"
                  className="sm-md-bubble-btn"
                  data-active={editor.isActive('code') ? 'true' : undefined}
                  aria-label="行内代码"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor.chain().focus().toggleCode().run()}
                >
                  <Code size={13} strokeWidth={2} />
                </button>
              </Tooltip>
              <Tooltip content="删除线" side="top" sideOffset={8}>
                <button
                  type="button"
                  className="sm-md-bubble-btn"
                  data-active={editor.isActive('strike') ? 'true' : undefined}
                  aria-label="删除线"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor.chain().focus().toggleStrike().run()}
                >
                  <Strikethrough size={13} strokeWidth={2} />
                </button>
              </Tooltip>
              <span className="sm-md-bubble-sep" />
              <Tooltip content="转为待办勾选框" side="top" sideOffset={8}>
                <button
                  type="button"
                  className="sm-md-bubble-btn"
                  data-active={editor.isActive('taskList') ? 'true' : undefined}
                  aria-label="转为待办勾选框"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor.chain().focus().toggleTaskList().run()}
                >
                  <CheckSquare size={13} strokeWidth={1.9} />
                </button>
              </Tooltip>
            </div>
          </BubbleMenu>
        ) : null}

        <EditorContent editor={editor} className="sm-md-editor-mount" />
      </div>
    );
  },
);
