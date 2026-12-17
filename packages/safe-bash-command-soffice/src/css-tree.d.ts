declare module "css-tree/parser" {
  const parse: typeof import("css-tree").parse;
  export default parse;
}

declare module "css-tree/utils" {
  export { ident } from "css-tree";
}
