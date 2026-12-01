import js from "@eslint/js";
import tseslint from "typescript-eslint";

// The watchtower exists to catch failures of the relayer and of the Bitcoin
// parsing and verification code it checks. Importing any of that code would
// let one bug hide itself, so these imports are refused outright.
const forbiddenImports = [
  { group: ["**/relayer", "**/relayer/**", "@writz/relayer", "@writz/relayer/**"], message: "The watchtower must not import relayer code." },
  { group: ["**/bitcoin-script", "**/bitcoin-script/**", "@writz/bitcoin-script", "@writz/bitcoin-script/**"], message: "The watchtower must not import bitcoin-script." },
  { group: ["**/spv-types", "**/spv-types/**"], message: "The watchtower must not import spv-types." },
  { group: ["@writz/sdk", "@writz/sdk/**", "**/packages/sdk", "**/packages/sdk/**"], message: "Read bitcoin-spv through plain Stellar RPC, not the SDK." },
  { group: ["bitcoinjs-lib", "bitcoinjs-lib/**"], message: "The watchtower never parses Bitcoin data itself: use the sources' own decoding." },
];

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ignores: ["node_modules/**"],
  },
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "no-restricted-imports": ["error", { patterns: forbiddenImports }],
    },
  },
);
