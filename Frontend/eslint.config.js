import js from "@eslint/js";
import globals from "globals";
import react from "eslint-plugin-react";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import { defineConfig, globalIgnores } from "eslint/config";

export default defineConfig([
  // Ignore generated files.
  globalIgnores(["dist", "node_modules"]),

  // React frontend files.
  {
    files: ["src/**/*.{js,jsx}"],
    extends: [
      js.configs.recommended,
      react.configs.flat.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
      parserOptions: {
        ecmaFeatures: {
          jsx: true,
        },
      },
    },
    settings: {
      react: {
        version: "detect",
      },
    },
    rules: {
      // React 19 with Vite uses the automatic JSX transform.
      "react/react-in-jsx-scope": "off",
      "react/jsx-uses-react": "off",

      // This project does not use PropTypes.
      "react/prop-types": "off",
    },
  },

  // Node.js test files and configuration files.
  {
    files: ["test/**/*.js", "*.config.js"],
    extends: [js.configs.recommended],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
  },

  // Allow intentional property exclusion in object destructuring.
  {
    files: ["src/components/RagAnswerBody/RagAnswerBody.jsx"],
    rules: {
      "no-unused-vars": [
        "error",
        {
          ignoreRestSiblings: true,
        },
      ],
    },
  },
]);
