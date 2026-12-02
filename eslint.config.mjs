import stylistic from '@stylistic/eslint-plugin';
import tseslint from 'typescript-eslint';

export default [{
    files: ['src/**/*.ts'],
    ignores: ['**/*.d.ts'],
    languageOptions: { parser: tseslint.parser },
    plugins: { '@typescript-eslint': tseslint.plugin, '@stylistic': stylistic },
    rules: {
        '@typescript-eslint/naming-convention': ['warn', {
            selector: 'import',
            format: ['camelCase', 'PascalCase']
        }],
        '@stylistic/semi': ['warn', 'always'],
        curly: 'warn',
        eqeqeq: 'warn',
        'no-throw-literal': 'warn'
    }
}];
