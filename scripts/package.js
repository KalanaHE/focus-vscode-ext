// Packages the .vsix. vsce turns the README's relative image paths (media/guide/...) into https
// links to the GitHub repository in package.json, because VS Code's extension page only loads
// images from https addresses. The pictures themselves are not shipped in the .vsix.
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const vsix = path.join(root, `focus-${require('../package.json').version}.vsix`);
execFileSync('npx', ['vsce', 'package', '--skip-license', '-o', vsix], { cwd: root, stdio: 'inherit' });
