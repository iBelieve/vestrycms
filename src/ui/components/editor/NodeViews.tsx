import {
  NodeViewContent,
  NodeViewWrapper,
  useEditorState,
  type ReactNodeViewProps,
} from "@tiptap/react";
import {
  ChevronDown,
  ChevronRight,
  CodeXml,
  GripVertical,
  Settings2,
  Trash,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ComponentConfig,
  ComponentFrame,
  Field,
  Schema,
} from "../../../config/types.js";
import { fillTemplate } from "../../../core/paths.js";
import { isRawExpression } from "../../../mdx/types.js";
import { cssToStyle, cx, fieldLabel, summarizeProps } from "../../lib/utils.js";
import { Icon } from "../Icon.js";
import { Button, Modal } from "../ui.js";
import { CodeInput } from "../fields/CodeInput.js";
// A component node edits its props with FieldRenderer, whose markdown
// fields contain this editor: recursion at render time only.
// fallow-ignore-next-line circular-dependency
import { changedValue, FieldRenderer } from "../fields/FieldRenderer.js";
import { useEditorEnv } from "./EditorContext.js";
import {
  assetToRepoPath,
  isRemoteUrl,
  type AssetField,
} from "../../../core/values.js";

/**
 * Keeps a value in local state while also pushing it to the document.
 *
 * Node-view edits reach the document through a ProseMirror transaction, and
 * the re-render with the new attrs arrives a tick later. A plain controlled
 * input therefore sees its old value restored and then replaced, which
 * throws the caret to the end on every keystroke. Local state re-renders
 * synchronously; external changes (undo, a reload) still flow in because
 * the document value is re-adopted whenever it differs from what we sent.
 */
function useDocumentValue<T>(
  value: T,
  commit: (next: T) => void,
): [T, (next: T | ((current: T) => T)) => void] {
  const [local, setLocal] = useState(value);
  const sent = useRef(value);
  useEffect(() => {
    if (value !== sent.current && !deepEqual(value, sent.current)) {
      sent.current = value;
      setLocal(value);
    }
  }, [value]);
  // A function is an update of the value as last sent, so that two changes
  // at once both count.
  const update = useCallback(
    (change: T | ((current: T) => T)) => {
      const next =
        typeof change === "function"
          ? (change as (current: T) => T)(sent.current)
          : change;
      sent.current = next;
      setLocal(next);
      commit(next);
    },
    [commit],
  );
  return [local, update];
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

function PropsForm({
  schema,
  props: docProps,
  onChange,
}: {
  schema: Schema;
  props: Record<string, unknown>;
  onChange: (props: Record<string, unknown>) => void;
}) {
  const [props, setProps] = useDocumentValue(docProps, onChange);
  const keys = new Set([...Object.keys(schema), ...Object.keys(props)]);
  return (
    <div className="v-fields">
      {[...keys].map((key) => {
        const field: Field | undefined = schema[key];
        const value = props[key];
        const raw = isRawExpression(value);
        if (!field || raw) {
          // Unknown prop or non-literal expression: edit as code.
          return (
            <div key={key} className="v-field">
              <label className="v-field__label">
                {field ? fieldLabel(key, field) : key}
                <span className="v-field__key">
                  {raw ? "expression" : "unknown prop"}
                </span>
              </label>
              <CodeInput
                value={raw ? value.$raw : JSON.stringify(value, null, 2)}
                language="javascript"
                rows={3}
                onChange={(v) =>
                  setProps((current) => ({ ...current, [key]: { $raw: v } }))
                }
              />
            </div>
          );
        }
        if (field.hidden) return null;
        return (
          <div
            key={key}
            className={cx(
              "v-field",
              field.width === "half" && "v-field--half",
              field.width === "third" && "v-field--third",
            )}
          >
            <FieldRenderer
              fieldKey={key}
              path={key}
              field={field}
              value={value}
              // An object or list setting changes with an update of its
              // value as it stands (see FieldProps.onChange).
              onChange={(v) =>
                setProps((current) => ({
                  ...current,
                  [key]: changedValue(v, current[key]),
                }))
              }
            />
          </div>
        );
      })}
    </div>
  );
}

export function ComponentNodeView(props: ReactNodeViewProps) {
  const env = useEditorEnv();
  const frame = env.components[String(props.node.attrs.name)]?.frame;
  return frame ? (
    <LiveBlockView {...props} frame={frame} />
  ) : (
    <BlockView {...props} />
  );
}

function BlockView({
  node,
  updateAttributes,
  deleteNode,
  selected,
}: ReactNodeViewProps) {
  const env = useEditorEnv();
  const commitProps = useCallback(
    (p: Record<string, unknown>) => updateAttributes({ props: p }),
    [updateAttributes],
  );
  const block = describeBlock(node, env.components);
  const [open, setOpen] = useState(() => opensAtFirst(block.schema));
  const { config, schema, props, acceptsChildren, hasProps } = block;

  return (
    <NodeViewWrapper
      className={cx(
        "v-block",
        selected && "is-selected",
        !open && !acceptsChildren && "is-collapsed",
      )}
    >
      <div
        className="v-block__header"
        contentEditable={false}
        data-drag-handle=""
      >
        <span className="v-block__icon">
          <Icon name={config?.icon ?? "box"} />
        </span>
        <span className="v-block__name">{config?.label ?? block.name}</span>
        <Thumbnail schema={schema} props={props} />
        <span className="v-block__summary">
          {open ? config?.description : summarizeProps(props)}
        </span>
        <div className="v-block__actions">
          {hasProps && (
            <Button
              variant="ghost"
              size="xs"
              icon
              title={open ? "Hide settings" : "Edit settings"}
              onClick={() => setOpen((o) => !o)}
            >
              {open ? <ChevronDown /> : <Settings2 />}
            </Button>
          )}
          <Button
            variant="ghost"
            size="xs"
            icon
            title="Remove block"
            onClick={deleteNode}
          >
            <Trash />
          </Button>
        </div>
      </div>
      {open && hasProps && (
        <div className="v-block__props" contentEditable={false}>
          <PropsForm schema={schema} props={props} onChange={commitProps} />
        </div>
      )}
      <BlockBody block={block} />
    </NodeViewWrapper>
  );
}

/**
 * A block with a `frame`: its content drawn as the site draws the block,
 * with its name and buttons in a bar that shows while the pointer is over
 * it, the caret is in it or it is selected. Settings open in a dialog.
 */
function LiveBlockView({
  node,
  editor,
  getPos,
  updateAttributes,
  deleteNode,
  selected,
  frame,
}: ReactNodeViewProps & { frame: ComponentFrame }) {
  const env = useEditorEnv();
  const commitProps = useCallback(
    (p: Record<string, unknown>) => updateAttributes({ props: p }),
    [updateAttributes],
  );
  const block = describeBlock(node, env.components);
  const { config, schema, props, hasProps } = block;
  const [editing, setEditing] = useState(false);
  const active = useEditorState({
    editor,
    selector: ({ editor }) => {
      const pos = nodePosition(getPos);
      if (pos === undefined) return false;
      const { from, to } = editor.state.selection;
      return from > pos && to < pos + node.nodeSize;
    },
  });
  const label = config?.label ?? block.name;

  return (
    <NodeViewWrapper
      className={cx("v-live", selected && "is-selected", active && "is-active")}
    >
      <div className="v-live__bar" contentEditable={false} data-drag-handle="">
        <span className="v-live__grip" title="Drag to move">
          <GripVertical />
        </span>
        <span className="v-live__name">
          <Icon name={config?.icon ?? "box"} />
          {label}
        </span>
        {hasProps && (
          <Button
            variant="ghost"
            size="xs"
            icon
            title="Edit settings"
            onClick={() => setEditing(true)}
          >
            <Settings2 />
          </Button>
        )}
        <Button
          variant="ghost"
          size="xs"
          icon
          title="Remove block"
          onClick={deleteNode}
        >
          <Trash />
        </Button>
      </div>
      <div className="v-live__frame" style={cssToStyle(frame.css)}>
        <NodeViewContent className="v-prose v-prose-nested" />
        <FrameFooter frame={frame} props={props} />
      </div>
      {editing && (
        <Modal
          title={`${label} settings`}
          onClose={() => setEditing(false)}
          footer={
            <Button variant="primary" onClick={() => setEditing(false)}>
              Done
            </Button>
          }
        >
          <PropsForm schema={schema} props={props} onChange={commitProps} />
        </Modal>
      )}
    </NodeViewWrapper>
  );
}

/** The node's position, or undefined once it has left the document. */
function nodePosition(getPos: ReactNodeViewProps["getPos"]) {
  try {
    const pos = getPos();
    return typeof pos === "number" ? pos : undefined;
  } catch {
    return undefined;
  }
}

/** The frame's footer, filled from the block's settings, when it shows. */
export function frameFooterText(
  frame: ComponentFrame,
  props: Record<string, unknown>,
): string | null {
  const footer = frame.footer;
  if (!footer) return null;
  if (footer.when !== undefined && isBlank(props[footer.when])) return null;
  return fillTemplate(footer.text, props);
}

const isBlank = (value: unknown) =>
  value === undefined ||
  value === null ||
  value === false ||
  (typeof value === "string" && value.trim() === "") ||
  (Array.isArray(value) && value.length === 0);

function FrameFooter({
  frame,
  props,
}: {
  frame: ComponentFrame;
  props: Record<string, unknown>;
}) {
  const text = frameFooterText(frame, props);
  if (text === null) return null;
  return (
    <div
      className="v-live__footer"
      contentEditable={false}
      style={cssToStyle(frame.footer?.css)}
    >
      {frame.footer?.icon && <Icon name={frame.footer.icon} />}
      {text}
    </div>
  );
}

type Block = ReturnType<typeof describeBlock>;

/**
 * A component node as the editor shows it: its config (none for a component
 * the site doesn't declare), props, whether it holds content and whether
 * it has any settings to edit.
 */
function describeBlock(
  node: ReactNodeViewProps["node"],
  components: Record<string, ComponentConfig>,
) {
  const name = String(node.attrs.name);
  const config: ComponentConfig | undefined = components[name];
  const props = (node.attrs.props ?? {}) as Record<string, unknown>;
  const schema = config?.props ?? {};
  // An undeclared component holds content if it has some, or had when parsed.
  const acceptsChildren = config
    ? Boolean(config.children)
    : node.childCount > 0 || Boolean(node.attrs.hasChildren);
  const hasProps =
    Object.keys(schema).length > 0 || Object.keys(props).length > 0;
  return { name, config, props, schema, acceptsChildren, hasProps };
}

/** The block's content, or a note when an unknown block has nothing to show. */
function BlockBody({ block }: { block: Block }) {
  if (block.acceptsChildren) {
    return (
      <div className="v-block__children">
        <NodeViewContent className="v-prose v-prose-nested" />
      </div>
    );
  }
  if (block.config || block.hasProps) return null;
  return <div className="v-block__empty">Unknown component with no props.</div>;
}

/** A block's settings start open when there are a few simple ones. */
function opensAtFirst(schema: Schema): boolean {
  const fields = Object.values(schema);
  return (
    fields.length > 0 &&
    fields.every((f) => f.type !== "array" && f.type !== "object")
  );
}

/** The first image the block's props hold, small, beside its name. */
function Thumbnail({
  schema,
  props,
}: {
  schema: Schema;
  props: Record<string, unknown>;
}) {
  const env = useEditorEnv();
  const image = Object.entries(schema).find(
    ([k, f]) => f.type === "image" && typeof props[k] === "string" && props[k],
  );
  if (!image) return null;
  const [key, field] = image as [string, AssetField];
  // A repository path (see EditorEnv.filePath) or a URL; without a file to
  // resolve against, the value as the document stores it.
  const value = String(props[key]);
  const repoPath =
    env.filePath === undefined ? assetToRepoPath(field, value, "") : value;
  const src = isRemoteUrl(value) ? value : env.assetUrl?.(repoPath);
  if (!src) return null;
  return (
    <img
      className="v-thumb"
      style={{ width: 36, height: 26 }}
      src={src}
      alt=""
    />
  );
}

export function InlineComponentNodeView({
  node,
  updateAttributes,
  deleteNode,
}: ReactNodeViewProps) {
  const env = useEditorEnv();
  const commitProps = useCallback(
    (p: Record<string, unknown>) => updateAttributes({ props: p }),
    [updateAttributes],
  );
  const name = String(node.attrs.name);
  const config = env.components[name];
  const [editing, setEditing] = useState(false);
  const props = (node.attrs.props ?? {}) as Record<string, unknown>;
  return (
    <NodeViewWrapper
      as="span"
      className="v-inline-component"
      data-name={name}
      onDoubleClick={() => setEditing(true)}
    >
      <NodeViewContent<"span"> as="span" />
      {editing && (
        <Modal
          title={`${config?.label ?? name} settings`}
          onClose={() => setEditing(false)}
          footer={
            <>
              <Button variant="danger" onClick={deleteNode}>
                <Trash /> Remove
              </Button>
              <Button variant="primary" onClick={() => setEditing(false)}>
                Done
              </Button>
            </>
          }
        >
          <PropsForm
            schema={config?.props ?? {}}
            props={props}
            onChange={commitProps}
          />
        </Modal>
      )}
    </NodeViewWrapper>
  );
}

const RAW_LABELS: Record<string, { label: string; hint: string }> = {
  expression: {
    label: "Expression",
    hint: "JavaScript expression rendered by MDX",
  },
  esm: { label: "Module code", hint: "Imports and exports kept verbatim" },
  html: { label: "Raw HTML", hint: "Passed through as-is" },
};

export function RawBlockNodeView({
  node,
  updateAttributes,
  deleteNode,
  selected,
}: ReactNodeViewProps) {
  const kind = String(node.attrs.kind ?? "expression");
  const [open, setOpen] = useState(false);
  const meta = RAW_LABELS[kind] ?? RAW_LABELS.expression;
  const commitValue = useCallback(
    (v: string) => updateAttributes({ value: v }),
    [updateAttributes],
  );
  const [value, setValue] = useDocumentValue(
    String(node.attrs.value ?? ""),
    commitValue,
  );
  return (
    <NodeViewWrapper
      className={cx("v-block v-block--raw", selected && "is-selected")}
    >
      <div
        className="v-block__header"
        contentEditable={false}
        data-drag-handle=""
      >
        <span className="v-block__icon">
          <CodeXml />
        </span>
        <span className="v-block__name">{meta.label}</span>
        <span className="v-block__summary">{meta.hint}</span>
        <div className="v-block__actions">
          <Button
            variant="ghost"
            size="xs"
            icon
            title={open ? "Collapse" : "Edit"}
            onClick={() => setOpen((o) => !o)}
          >
            {open ? <ChevronDown /> : <ChevronRight />}
          </Button>
          <Button
            variant="ghost"
            size="xs"
            icon
            title="Remove"
            onClick={deleteNode}
          >
            <Trash />
          </Button>
        </div>
      </div>
      <div contentEditable={false}>
        {open ? (
          <div className="v-block__code">
            <textarea
              value={value}
              onChange={(e) => setValue(e.target.value)}
              spellCheck={false}
            />
          </div>
        ) : (
          <pre className="v-block__code">
            {kind === "expression" ? `{${value}}` : value}
          </pre>
        )}
      </div>
    </NodeViewWrapper>
  );
}
