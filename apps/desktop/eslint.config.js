import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

/** A function that does nothing, as the handler of a failure. */
const SAYS_NOTHING =
  ":matches(ArrowFunctionExpression[body.type='Identifier'][body.name='undefined'], ArrowFunctionExpression[body.type='Literal'][body.raw='null'], :matches(ArrowFunctionExpression, FunctionExpression)[body.type='BlockStatement'][body.body.length=0])";
const QUIET = "A failure is said on the status line (attempt, in lib/messages) or kept quiet for a stated reason (quietly, in lib/quietly).";
/** Class names that set a type size or a colour of their own (text-[13px], bg-[#fff]). */
const LOOSE = "/(^|[\\s:])((text|leading)-\\[[\\d.]+(px|rem|em)|(bg|text|border|outline|fill|stroke)-\\[(#|rgb|hsl|color-mix))/";
const TOKENS = "Type sizes and colours are tokens (src/styles.css, DESIGN.md).";

export default tseslint.config(
  { ignores: ["dist", "src-tauri"] },
  {
    files: ["**/*.{ts,tsx}"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended, reactHooks.configs.flat.recommended],
    languageOptions: { ecmaVersion: 2023, globals: globals.browser },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        { selector: `CallExpression[callee.property.name='catch'] > ${SAYS_NOTHING}`, message: QUIET },
        { selector: `CallExpression[callee.property.name='then'] > ${SAYS_NOTHING}:nth-child(2)`, message: QUIET },
        { selector: ":matches(MemberExpression[property.name='isComposing'], MemberExpression[property.name='keyCode'])", message: "Whether an IME is composing is asked of composing(), in lib/text." },
        { selector: "CatchClause > BlockStatement[body.length=0]", message: QUIET },
        { selector: `JSXAttribute[name.name='className'] Literal[value=${LOOSE}]`, message: TOKENS },
        { selector: `JSXAttribute[name.name='className'] TemplateElement[value.raw=${LOOSE}]`, message: TOKENS },
      ],
      "no-restricted-imports": [
        "error",
        { name: "@tauri-apps/api/core", importNames: ["invoke"], message: "The shell is asked through src/lib/ipc.ts, where every command has its types." },
      ],
    },
  },
  { files: ["src/lib/ipc.ts"], rules: { "no-restricted-imports": "off" } },
  {
    files: ["e2e/**/*.ts", "scripts/**/*.ts", "vite.config.ts"],
    languageOptions: { globals: globals.node },
  },
);
