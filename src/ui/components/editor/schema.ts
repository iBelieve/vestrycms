import { TableKit } from "@tiptap/extension-table";
import Subscript from "@tiptap/extension-subscript";
import Superscript from "@tiptap/extension-superscript";
import { Placeholder } from "@tiptap/extensions";
import StarterKit from "@tiptap/starter-kit";
import type {
  TextDecorationConfig,
  TextStyleConfig,
} from "../../../config/types.js";
import {
  FootnoteDefinition,
  FootnoteReference,
  HardBreakMarks,
  ListAttributes,
  MdxComponent,
  MdxEsm,
  MdxExpression,
  MdxImage,
  MdxInlineComponent,
  MdxInlineExpression,
  RawHtml,
  RawInlineHtml,
  Small,
  TextClass,
} from "./extensions.js";
import { TextDecorations } from "./text-decorations.js";

export interface EditorExtensionOptions {
  /** Maps a stored image path to a URL the browser can load. */
  resolveSrc?: (src: string) => string;
  placeholder?: string;
  /** The site's text styles, to preview styled spans. */
  textStyles?: Record<string, TextStyleConfig>;
  /** Text the site restyles when rendering, styled the same here. */
  textDecorations?: Record<string, TextDecorationConfig>;
}

/**
 * The rich text editor's extensions. Its schema must accept every node type
 * and attribute `parseMdx` produces, or they are lost when a page is saved.
 */
export function editorExtensions(options: EditorExtensionOptions = {}) {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3, 4] },
      link: { openOnClick: false, autolink: true, defaultProtocol: "https" },
      codeBlock: { languageClassPrefix: "language-" },
      dropcursor: { color: "var(--v-primary)", width: 2 },
    }),
    Superscript,
    Subscript,
    // Underline comes with StarterKit.
    Small,
    TextClass.configure({ styles: options.textStyles ?? {} }),
    MdxImage.configure({ resolveSrc: options.resolveSrc ?? ((src) => src) }),
    TableKit.configure({ table: { resizable: false } }),
    Placeholder.configure({
      placeholder: options.placeholder ?? "Start writing…",
    }),
    MdxComponent,
    MdxInlineComponent,
    MdxExpression,
    MdxInlineExpression,
    MdxEsm,
    RawHtml,
    RawInlineHtml,
    ListAttributes,
    HardBreakMarks,
    FootnoteDefinition,
    FootnoteReference,
    TextDecorations.configure({
      decorations: options.textDecorations ?? {},
    }),
  ];
}
