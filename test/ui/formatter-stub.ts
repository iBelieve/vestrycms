/** `virtual:vestry/formatter` in tests: the module a project without a formatter gets. */
export const available = false;
export const pathPrefix = "";
export const ignore: string[] = [];
export const siteIgnore: string[] = [];
export const settings = {
  defaults: {},
  options: {},
  overrides: [],
  editorconfig: [],
};
export async function formatFile(text: string): Promise<string> {
  return text;
}
