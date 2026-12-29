/**
 * Vestry configuration types.
 *
 * Everything here is plain, JSON-serializable data. The integration embeds the
 * config into the server bundle and ships it to the control panel over the
 * API, so field definitions cannot contain functions. Behaviour that would
 * normally be a callback (preview URLs, slug generation, default values) is
 * expressed as small templates or declarative options instead.
 */

export type FieldType =
  | "text"
  | "textarea"
  | "slug"
  | "number"
  | "boolean"
  | "date"
  | "datetime"
  | "select"
  | "multiselect"
  | "color"
  | "image"
  | "file"
  | "reference"
  | "object"
  | "array"
  | "blocks"
  | "markdown"
  | "code"
  | "json"
  | "crop"
  | "focalPoint"
  | "tree";

/**
 * The type parameters of the field interfaces hold what `fields.*` was given
 * (`R` is `required`), so that `vestrycms/astro` can type an entry's data.
 * Each has a default that allows anything, so `TextField` is any text field.
 */
export interface FieldBase<
  T extends FieldType = FieldType,
  R extends boolean = boolean,
> {
  type: T;
  /** Human label. Defaults to a title-cased version of the key. */
  label?: string;
  /** Help text rendered under the input. */
  description?: string;
  required?: R;
  /** Show in the sidebar rail of the entry editor instead of the main column. */
  sidebar?: boolean;
  /** Hide from the editor entirely (value is preserved on save). */
  hidden?: boolean;
  /** Make the input read-only in the editor. */
  readOnly?: boolean;
  /**
   * Show the field only in these entries' editors, by slug (for example
   * `["index"]` for the home page). Other entries keep any value it has.
   * For a collection's top-level fields; new entries don't take its default.
   */
  entries?: string[];
  /** Width in the main column: full width or half (two fields per row). */
  width?: "full" | "half" | "third";
}

export interface TextField<R extends boolean = boolean> extends FieldBase<
  "text",
  R
> {
  placeholder?: string;
  maxLength?: number;
  /** Validate against a regular expression (source string). */
  pattern?: string;
  default?: string;
}

export interface TextareaField<R extends boolean = boolean> extends FieldBase<
  "textarea",
  R
> {
  placeholder?: string;
  rows?: number;
  maxLength?: number;
  default?: string;
}

export interface SlugField<R extends boolean = boolean> extends FieldBase<
  "slug",
  R
> {
  /** Field key the slug is generated from while the entry is new. */
  from?: string;
  default?: string;
}

export interface NumberField<R extends boolean = boolean> extends FieldBase<
  "number",
  R
> {
  min?: number;
  max?: number;
  step?: number;
  default?: number;
}

export interface BooleanField<R extends boolean = boolean> extends FieldBase<
  "boolean",
  R
> {
  default?: boolean;
}

export interface DateField<
  R extends boolean = boolean,
  T extends "optional" = "optional",
> extends FieldBase<"date", R> {
  /** "now" defaults new entries to today, in the editor's time zone. */
  default?: "now";
  /**
   * Allow an optional wall-clock time. The value stays `YYYY-MM-DD` when no
   * time is set and becomes `YYYY-MM-DDTHH:mm` when one is.
   */
  time?: T;
  /** Hint shown next to the time input when it is empty, e.g. "defaults to 9:00 AM". */
  timeHint?: string;
  /**
   * Where the value is kept. With `"filename"` the date is the `YYYY-MM-DD-`
   * prefix of the entry's file name (`2026-03-01-title.mdx`) instead of a
   * frontmatter key, so there is one date and it sorts the folder. Changing
   * it in the editor renames the file, which also changes any URL built
   * from the slug. For collections with one file per entry, on a top-level
   * field, at most one per collection; `time` is not supported.
   */
  storeIn?: "frontmatter" | "filename";
}

export interface DatetimeField<
  R extends boolean = boolean,
  St extends "local" | "iso" = "local" | "iso",
  A extends boolean = boolean,
> extends FieldBase<"datetime", R> {
  /**
   * How the value is stored:
   * - "local": wall-clock ISO without zone, e.g. `2026-06-14T09:00`
   * - "iso": full ISO instant in UTC (`toISOString()`)
   *
   * Defaults to "local", or "iso" for an `autoUpdate` field. A wall-clock
   * time is the editor's own, from the browser's time zone.
   */
  storage?: St;
  /** "now" defaults new entries to the current time. */
  default?: "now";
  /**
   * Automatically set the field to the current time whenever the entry is
   * saved (e.g. `updatedDate`). The field is shown read-only.
   */
  autoUpdate?: A;
}

export interface SelectOption<V extends string = string> {
  label: string;
  value: V;
  /** Optional swatch colour for the option (used by the liturgical colour picker). */
  color?: string;
}

export interface SelectField<
  R extends boolean = boolean,
  V extends string = string,
> extends FieldBase<"select", R> {
  options: SelectOption<V>[];
  default?: string;
  /** Allow clearing the value. */
  clearable?: boolean;
}

export interface MultiselectField<
  R extends boolean = boolean,
  V extends string = string,
> extends FieldBase<"multiselect", R> {
  options: SelectOption<V>[];
  default?: string[];
}

export interface ColorField<R extends boolean = boolean> extends FieldBase<
  "color",
  R
> {
  default?: string;
}

/**
 * How an asset reference is written into the content file.
 *
 * - "relative": path relative to the entry file (`../../assets/covers/x.jpg`).
 *   This is what Astro's `image()` schema helper expects.
 * - "filename": the bare file name (`x.jpg`). Useful when the site resolves
 *   assets itself with `import.meta.glob`.
 * - "public": the URL path under `public/` (`/bulletins/x.pdf`).
 * - "repo": the repository-relative path (`src/assets/covers/x.jpg`).
 */
export type AssetStorage = "relative" | "filename" | "public" | "repo";

export interface AssetFieldOptions<
  D extends string = string,
  St extends AssetStorage = AssetStorage,
> {
  /** Repository directory that holds the files, e.g. `src/assets/covers`. */
  directory: D;
  /** How the chosen file is referenced from the content. Defaults to "relative" under src/, "public" under public/. */
  storeAs?: St;
  /** Accepted extensions (without the dot). */
  accept?: string[];
  /** Allow uploading new files from the editor. Defaults to true. */
  upload?: boolean;
}

export interface ImageField<
  R extends boolean = boolean,
  D extends string = string,
  St extends AssetStorage = AssetStorage,
>
  extends FieldBase<"image", R>, AssetFieldOptions<D, St> {
  default?: string;
}

export interface FileField<R extends boolean = boolean>
  extends FieldBase<"file", R>, AssetFieldOptions {
  default?: string;
}

export interface ReferenceField<
  R extends boolean = boolean,
  C extends string = string,
> extends FieldBase<"reference", R> {
  /** Collection key to pick from. */
  collection: C;
  default?: string;
}

export interface ObjectField<
  R extends boolean = boolean,
  S extends Schema = Schema,
> extends FieldBase<"object", R> {
  fields: S;
  /** Render inline instead of as a collapsible group. */
  inline?: boolean;
}

export interface ArrayField<
  R extends boolean = boolean,
  F extends Field = Field,
> extends FieldBase<"array", R> {
  /** Shape of each item. */
  of: F;
  /** Field key (for object items) to use as each item's title in the list. */
  itemLabel?: string;
  min?: number;
  max?: number;
  /** Label used on the "Add" button, e.g. "Add item". */
  addLabel?: string;
}

/** One of the kinds of block a `blocks` field holds. */
export interface BlockType<S extends Schema = Schema> {
  /** Name in the add menu and on the block. Defaults to a title-cased version of the key. */
  label?: string;
  /** Help text in the add menu. */
  description?: string;
  /** The icon in the add menu and on the block, as for a collection's `icon`. */
  icon?: string;
  fields: S;
  /** Field key to use as the block's title in the list. */
  itemLabel?: string;
}

/**
 * A list of blocks of different kinds (page sections, for example). Each
 * item is an object that names its kind under `typeKey`, beside that
 * kind's own fields: `{ type: "quote", text: "…" }`.
 */
export interface BlocksField<
  R extends boolean = boolean,
  B extends Record<string, Schema> = Record<string, Schema>,
  K extends string = string,
> extends FieldBase<"blocks", R> {
  /** The kinds of block, by the name written under `typeKey`. */
  types: { [Name in keyof B]: BlockType<B[Name]> };
  /** Key that names each item's kind. Defaults to "type". */
  typeKey?: K;
  min?: number;
  max?: number;
  /** Label used on the "Add" button. Defaults to "Add block". */
  addLabel?: string;
}

export interface MarkdownField<R extends boolean = boolean> extends FieldBase<
  "markdown",
  R
> {
  /** Component names (from `config.components`) that may be inserted. */
  components?: string[];
  /** Height hint for the editor in rows. */
  rows?: number;
  default?: string;
}

export interface CodeField<R extends boolean = boolean> extends FieldBase<
  "code",
  R
> {
  language?: "markdown" | "yaml" | "json" | "javascript" | "text";
  rows?: number;
  default?: string;
}

export interface JsonField<R extends boolean = boolean> extends FieldBase<
  "json",
  R
> {
  default?: unknown;
}

/**
 * A crop rectangle for a sibling image field, stored in the image's natural
 * pixel coordinates as `{ x, y, width, height }`.
 */
export interface CropField<R extends boolean = boolean> extends FieldBase<
  "crop",
  R
> {
  /** Key of the image field (at the same level) this crop applies to. */
  image: string;
  /** Lock the rectangle to an aspect ratio, e.g. `16 / 9` or `8 / 9`. */
  aspect?: number;
  /** Smallest allowed width/height in pixels. Defaults to 16. */
  minSize?: number;
}

/**
 * A focal point for a sibling image field, stored as percentages
 * `{ x, y }` (0–100) suitable for CSS `object-position`.
 */
export interface FocalPointField<R extends boolean = boolean> extends FieldBase<
  "focalPoint",
  R
> {
  /** Key of the image field (at the same level) this focal point applies to. */
  image: string;
  /** Aspect ratios previewed next to the picker, e.g. `["16:9", "1:1"]`. */
  previews?: string[];
}

/**
 * A tree of nodes (e.g. a navigation menu). Each node has the given fields
 * plus a `children` array (the key is configurable) holding nested nodes.
 * The editor supports collapsing, inline editing, adding children, and
 * drag-and-drop to reorder or re-parent (drag sideways to change depth).
 */
export interface TreeField<
  R extends boolean = boolean,
  S extends Schema = Schema,
  K extends string = string,
> extends FieldBase<"tree", R> {
  /** Fields of each node (excluding the children array). */
  fields: S;
  /** Key that holds nested nodes. Defaults to "children". */
  childrenKey?: K;
  /** Maximum nesting depth; 1 means a flat list. Defaults to unlimited. */
  maxDepth?: number;
  /** Field shown as each node's label. Defaults to "title". */
  itemLabel?: string;
  /** Field shown in muted text after the label, e.g. "url". */
  itemDetail?: string;
  /** Label for the add button. */
  addLabel?: string;
}

export type Field =
  | TextField
  | TextareaField
  | SlugField
  | NumberField
  | BooleanField
  | DateField
  | DatetimeField
  | SelectField
  | MultiselectField
  | ColorField
  | ImageField
  | FileField
  | ReferenceField
  | ObjectField
  | ArrayField
  | BlocksField
  | MarkdownField
  | CodeField
  | JsonField
  | CropField
  | FocalPointField
  | TreeField;

export type Schema = Record<string, Field>;

/** File formats Vestry knows how to read and write. */
export type EntryFormat = "mdx" | "md" | "yaml" | "json";

export interface StatusConfig {
  /** Boolean field that controls published state. */
  field: string;
  /** Value of `field` that means "published". Defaults to `true`. */
  publishedWhen?: boolean;
}

export interface SortConfig {
  field: string;
  direction?: "asc" | "desc";
}

export interface ListColumn {
  /** Field key, or "slug" / "status" / "updated". */
  field: string;
  label?: string;
}

export interface BodyConfig {
  /** Component names (from `config.components`) that may be inserted into the body. */
  components?: string[];
  /** Where images inserted into the body are stored and how they're referenced. */
  images?: AssetFieldOptions;
  /** Label for the body editor. */
  label?: string;
  /** Placeholder shown when empty. */
  placeholder?: string;
}

/**
 * A titled group of fields in the entry editor. Sections in the main column
 * render as cards in the order given; `sidebar: true` puts the card in the
 * rail. The string `"body"` places the content editor among the sections.
 * Fields not named by any section fall into a "Details" card (or the rail,
 * for fields with `sidebar: true`).
 */
export interface FieldSection {
  label: string;
  description?: string;
  fields: string[];
  sidebar?: boolean;
}

export type EditorSection = FieldSection | "body";

/**
 * A named kind of entry within a collection, with fields of its own (see
 * `CollectionConfig.templates`).
 */
export interface EntryTemplate {
  /** Shown to editors. Defaults to a title-cased version of the name. */
  label?: string;
  /** Help text shown under the template picker. */
  description?: string;
  /**
   * Fields these entries have besides the collection's. A key can't be one
   * of the shared `schema`'s; two templates may use the same key.
   */
  schema?: Schema;
  /** Sections for these entries, in place of the collection's. */
  sections?: EditorSection[];
  /** Body settings for these entries, in place of the collection's. */
  body?: BodyConfig | false;
  /**
   * Fixes the template to these entries, by slug (`["about"]`). They always
   * use it, no other entry can, and nothing about it is saved in the file.
   * Like `reservedSlugs`, the slugs can't be renamed, deleted or taken by
   * another entry.
   */
  slugs?: string[];
}

export interface CollectionConfig<
  S extends Schema = Schema,
  T extends Record<string, EntryTemplate> = Record<string, EntryTemplate>,
  K extends string = string,
  D extends string = string,
> {
  label: string;
  /** Singular label, e.g. "Sermon". */
  singular?: string;
  /**
   * Where entries live, relative to the project root. Exactly one `*` (or
   * `**`) stands in for the entry slug:
   *
   * - `src/content/sermons/*.mdx`   one file per entry
   * - `src/content/posts/** /index.md` nested folders, folder-per-entry
   * - `src/content/preachers.json`  no wildcard: a single JSON/YAML file holding an array of entries
   */
  path: string;
  /** Defaults to the file extension of `path`. */
  format?: EntryFormat;
  /** The entries' fields; with `templates`, the ones every entry has. */
  schema: S;
  /**
   * Kinds of entries with different fields, by name: `schema` holds what
   * every entry has, and each template adds its own. A template with `slugs`
   * is fixed to those entries. Editors choose from the others, and the
   * choice is saved in the file under `templateField`.
   */
  templates?: T;
  /** The frontmatter key an entry's template is saved under. Defaults to "template". */
  templateField?: K;
  /**
   * The template new entries start with, and entries whose file names none
   * use. Without it, an entry can have no template, only the shared fields.
   */
  defaultTemplate?: D;
  /**
   * Body configuration for `md`/`mdx` collections. Set to `false` to hide the
   * body editor (e.g. for data-only collections).
   */
  body?: BodyConfig | false;
  /** Field used as the entry title in listings and the editor header. Defaults to "title". */
  titleField?: string;
  /** Group fields into titled cards in the editor. */
  sections?: EditorSection[];
  /** For single-file collections: the field holding the entry id. Defaults to "id". */
  idField?: string;
  /** How slugs are generated for new entries. */
  slug?: {
    /** Field key the slug is derived from; defaults to the title field. */
    from?: string;
    /**
     * Template, e.g. `{date}-{title}` or `{date|year}/{date|month}/{title}`.
     * Field values are slugified; the rest is kept, so a `/` makes folders
     * (which needs a `**` path). `|year`, `|month` and `|day` take the parts
     * of a date.
     */
    template?: string;
  };
  status?: StatusConfig;
  sort?: SortConfig;
  /**
   * Columns of the entry list, in order. The title always shows, as the
   * entry's link with its subtitle or excerpt under it; listing the title
   * field here only sets its place and label. Defaults to the sort field.
   */
  columns?: (string | ListColumn)[];
  /**
   * Show the entry list as a tree, nesting entries by the folders in their
   * slugs (`a/b` under `a`), for a `**` path. `true` adds a Tree/List
   * toggle that opens on the tree; `"only"` shows the tree with no toggle.
   * A search or status filter always lists its matches flat.
   */
  tree?: boolean | "only";
  /** Fields searched by the list filter. Defaults to the title field. */
  searchFields?: string[];
  /**
   * Preview URL template, e.g. `/sermons/{slug}`. Any schema field may be
   * referenced in braces, with the same filters as `slug.template`
   * (`/{date|year}/{slug}`).
   */
  previewUrl?: string;
  /**
   * The icon beside it in the sidebar and on the dashboard: a Lucide name
   * from the panel's set (`ICON_NAMES`). Any other name is an error at
   * startup.
   */
  icon?: string;
  /** Commit message template. Supports `{action}`, `{collection}`, `{slug}`, `{title}`. */
  commitMessage?: string;
  /**
   * Show a "Recent …" list on the dashboard, and a New button for the
   * collection in the dashboard's top bar (unless the collection is
   * `fixedEntries` or `readOnly`). Defaults to true when `sort` points at a
   * date/datetime field, unless `dashboard` is `false`. A number sets how
   * many entries to show. The list is newest first by the sort field's
   * date, or else by the first date column's, and in the sort order when
   * there is neither.
   */
  recent?: boolean | number;
  /**
   * `false` leaves the collection off the dashboard: no tile, no "Recent …"
   * list and no New button there. It stays in the sidebar. For collections
   * editors rarely open, such as categories, authors or generated entries.
   * Asking such a collection for a recent list (`recent: true` or a number
   * above 0) is an error at startup.
   */
  dashboard?: boolean;
  /**
   * `true` keeps the set of entries as the site has it: their fields and
   * bodies can be edited, but entries can't be created, deleted or renamed
   * in the control panel. For entries the site depends on one by one, see
   * `reservedSlugs`.
   */
  fixedEntries?: boolean;
  /**
   * `true` makes the collection read-only in the control panel, for entries
   * a script or another tool writes: they can be opened and viewed, but
   * nothing can be saved, created, renamed or deleted.
   */
  readOnly?: boolean;
  /**
   * Slugs the site depends on, such as pages kept at fixed routes
   * (`["index", "404"]`) or names its other routes already use. An entry
   * at one can't be renamed or deleted, and no other entry can be created
   * at or renamed to one, or, in a collection with folders (`**`), to a
   * slug under one (`sermons/index`).
   */
  reservedSlugs?: string[];
  /**
   * The collection's special entries, such as its home and 404 pages,
   * listed first, above a divider, in this order, whatever the sort, view
   * or folder. Each is a slug, or a slug with the name of an icon shown
   * before its title: `[{ slug: "index", icon: "house" }, "404"]`.
   * Defaults, in a collection of a file per entry, to the home page,
   * `index`, and in `src/pages/` also to the error pages, `404` and `500`,
   * each with an icon. `[]` pins none.
   */
  pinned?: (string | PinnedEntry)[];
}

/** A pinned entry's slug, and the icon shown before its title. */
export interface PinnedEntry {
  slug: string;
  /** An icon name, as for a collection's `icon`. */
  icon?: string;
}

export interface SingletonConfig<S extends Schema = Schema> {
  label: string;
  path: string;
  format?: EntryFormat;
  schema: S;
  body?: BodyConfig | false;
  /** Group fields into titled cards in the editor. */
  sections?: EditorSection[];
  previewUrl?: string;
  /** The icon beside it in the sidebar, as for a collection's `icon`. */
  icon?: string;
  commitMessage?: string;
}

export interface ComponentConfig {
  /** Label shown in the insert menu. Defaults to the component name. */
  label?: string;
  description?: string;
  /** The icon in the insert menu and on the block, as for a collection's `icon`. */
  icon?: string;
  /**
   * Import specifier written at the top of the MDX file when the component
   * is used, e.g. `@/components/blocks/Highlights.astro`. Omit for components
   * provided globally (MDX `components` prop) or plain HTML tags.
   */
  import?: string;
  /** Named import instead of default. */
  namedImport?: boolean;
  /** Props editable in the control panel. */
  props?: Schema;
  /**
   * Whether the component wraps rich text children. `true` gives a nested
   * editor; `"text"` restricts children to inline content; `false` (default)
   * is self-closing.
   */
  children?: boolean | "text";
  /** Render inline (within a paragraph) rather than as a block. */
  inline?: boolean;
}

/** A named inline style for rich text: a class on a `<span>`. */
export interface TextStyleConfig {
  /** Shown in the editor's Styles menu. */
  label: string;
  /** Class written to the span, e.g. `text-red` for `<span class="text-red">`. */
  class: string;
  /**
   * CSS declarations that preview the style in the editor, e.g.
   * `color: #dc2626`. The site styles the class itself; without a preview
   * the editor outlines the text.
   */
  css?: string;
}

export interface AssetContainerConfig {
  label: string;
  /** Repository directory, e.g. `src/assets/images` or `public/bulletins`. */
  directory: string;
  /** Accepted extensions (without the dot). Defaults to common image types. */
  accept?: string[];
  /** The icon beside it in the sidebar, as for a collection's `icon`. */
  icon?: string;
}

export interface NavigationGroup {
  label: string;
  /** Collection, singleton or asset container keys, prefixed: `collections.sermons`, `singletons.site`, `assets.images`. */
  items: string[];
}

export interface RepoConfig {
  /** GitHub owner (user or organisation). */
  owner: string;
  /** Repository name. */
  name: string;
  /** Branch that commits go to. Defaults to the repository default branch. */
  branch?: string;
}

export interface AuthConfig {
  /**
   * Email addresses that are always admins. They can sign in before anyone
   * has invited them (the first admin bootstraps the user list) and cannot
   * be removed or demoted from the control panel.
   */
  admins?: string[];
  /**
   * Prefix for the sign-in tables (`user`, `session`, `account`,
   * `verification`, `rateLimit`), e.g. `mysite_` for `mysite_user`. Lets
   * several sites share one D1 database, each with its own users and
   * sessions. Lowercase letters, digits and underscores, starting with a
   * letter (table names ignore case, so `Site_` would clash with `site_`).
   * Changing it on a live site starts it with an empty user list.
   */
  tablePrefix?: string;
}

export interface DeploysConfig {
  /**
   * The check run that reports the site's build and deploy: runs whose name
   * starts with this. Defaults to Cloudflare's, `Workers Builds` (Workers
   * Builds names its runs `Workers Builds: <worker>`) and `Cloudflare Pages`.
   * Name one Worker, e.g. `Workers Builds: website`, when a repository
   * builds several.
   */
  check?: string;
}

/**
 * Site analytics, shown on the Analytics page and the dashboard. Each
 * provider is a variant of this union, told apart by `provider`.
 */
export type AnalyticsConfig = PlausibleAnalyticsConfig | GoogleAnalyticsConfig;

export interface PlausibleAnalyticsConfig {
  provider: "plausible";
  /** The site's domain as Plausible knows it, e.g. `example.org`. */
  siteId: string;
  /**
   * The Plausible server, for a self-hosted one, e.g.
   * `https://analytics.example.org`. Defaults to `https://plausible.io`.
   * Vestry reads it with the Stats API key in `VESTRY_PLAUSIBLE_API_KEY`.
   */
  host?: string;
}

export interface GoogleAnalyticsConfig {
  provider: "google-analytics";
  /**
   * The Google Analytics 4 property's ID, the number under Admin › Property
   * details (e.g. `123456789`; not the `G-…` measurement ID). Vestry reads
   * it as the service account whose JSON key is in
   * `VESTRY_GOOGLE_ANALYTICS_CREDENTIALS`, which needs the Viewer role on
   * the property.
   */
  propertyId: string;
}

export interface MailConfig {
  /**
   * `resend` sends through Resend (API key in `VESTRY_RESEND_API_KEY`);
   * `console` prints emails to the server log (development only).
   */
  provider: "resend" | "console";
  /** The From address, e.g. `Vestry <vestry@example.org>`. */
  from: string;
}

/**
 * A form on the site whose submissions the site saves with
 * `saveSubmission` (from `vestrycms/forms`). Admins read them on the form's
 * page in the control panel.
 */
export interface FormConfig {
  /** Shown in the sidebar and as the page's title, e.g. "Contact form". */
  label: string;
  /** Sidebar icon (one of the panel's icons); defaults to `mail`. */
  icon?: string;
  /**
   * The fields the list shows, in order, by the keys the site saves. Defaults
   * to the first three of each submission. A field named `email` also gets
   * a Reply link on the submission's page.
   */
  columns?: string[];
}

/** The site's logo for each kind of surface. Give at least one. */
export interface LogoConfig {
  /**
   * For dark surfaces: the top bar, and the sign-in page when the system is
   * in dark mode. A light or reverse version of the logo.
   */
  onDark?: string;
  /**
   * For light surfaces: the sign-in page. Without it, the sign-in page shows
   * the `onDark` logo on a dark plate.
   */
  onLight?: string;
}

export interface SignInConfig {
  /**
   * Show the site's name under its logo. Off by default, since the logo
   * usually carries the name; without a logo the name always shows.
   */
  showName?: boolean;
}

export interface VestryConfig<
  C extends Record<string, CollectionConfig> = Record<string, CollectionConfig>,
  S extends Record<string, SingletonConfig> = Record<string, SingletonConfig>,
> {
  /** Display name for the control panel. */
  name?: string;
  /**
   * The site's logo, shown in the control panel's top bar instead of the
   * name and on the sign-in page. Each logo is a repository path (e.g.
   * `src/assets/logo.svg`, bundled into the build, or served through Vestry
   * when the file is not there at build time) or an absolute URL. A single
   * path is the logo for dark surfaces (`onDark`); give `{ onDark, onLight }`
   * so light surfaces show a logo drawn for them.
   */
  logo?: string | LogoConfig;
  /** Public site URL, used for preview links. */
  siteUrl?: string;
  repo: RepoConfig;
  collections?: C;
  singletons?: S;
  components?: Record<string, ComponentConfig>;
  /**
   * Inline styles offered in the rich text editor's Styles menu, keyed by a
   * name of your choosing. Each wraps the selection in a `<span>` with the
   * style's class.
   */
  textStyles?: Record<string, TextStyleConfig>;
  assets?: Record<string, AssetContainerConfig>;
  /** Optional navigation grouping; defaults to Collections / Singletons / Assets. */
  navigation?: NavigationGroup[];
  /** Default commit message template. */
  commitMessage?: string;
  /**
   * Format files before saving as the project's formatter would. Defaults to
   * true: Oxfmt when the project has an Oxfmt config (`.oxfmtrc.json`, …) or
   * lists `oxfmt` in its `package.json`, else Prettier when it has a Prettier
   * config or lists `prettier`. `"oxfmt"` or `"prettier"` names the
   * formatter instead. Set to false to save files exactly as the editor
   * serialises them, for example if Prettier does not format your content
   * safely: its MDX support (which Oxfmt uses too) predates MDX 2 and can
   * break a blockquote that contains inline HTML. Then add the content
   * directories to `.prettierignore` or Oxfmt's `ignorePatterns`.
   */
  format?: boolean | "prettier" | "oxfmt";
  /** The sign-in page. */
  signIn?: SignInConfig;
  /** Sign-in: who may edit. Users sign in with a code emailed to them. */
  auth?: AuthConfig;
  /** Outbound email for sign-in codes and invitations. Required in production. */
  mail?: MailConfig;
  /**
   * Show the build and deploy status of recent saves, read from the check
   * runs the host posts on each commit (the GitHub App needs Checks: read).
   * On by default; `false` turns it off.
   */
  deploys?: false | DeploysConfig;
  /**
   * Show visitor numbers from the site's analytics on an Analytics page and
   * the dashboard. Off unless set.
   */
  analytics?: AnalyticsConfig;
  /**
   * The site's forms, keyed by the name the site saves submissions under.
   * Each gets a page that lists them, for admins. Stored in the sign-in
   * database (the D1 binding), in the `submission` table with
   * `auth.tablePrefix` before it.
   */
  forms?: Record<string, FormConfig>;
}
