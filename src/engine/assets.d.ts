// Modules scripts/build-native.mjs makes for the engine bundle.

declare module "katex/dist/katex.min.css" {
  const text: string;
  export default text;
}

// Every font in katex/dist/fonts, by file name, in base64.
declare module "tmdr:katex-fonts" {
  const fonts: Readonly<Record<string, string>>;
  export default fonts;
}
