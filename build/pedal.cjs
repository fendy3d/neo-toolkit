// Compiles the foot pedal helper (native/) for the system this runs on, into native/out.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const from = path.join(__dirname, '..', 'native');
const out = path.join(from, 'out');
fs.mkdirSync(out, { recursive: true });

if (process.platform === 'darwin') {
  execFileSync('clang', ['-Wall', '-Werror', '-O2', '-mmacosx-version-min=12.0', '-arch', 'arm64', '-arch', 'x86_64',
    '-framework', 'CoreFoundation', '-framework', 'IOKit', path.join(from, 'pedal-mac.c'), '-o', path.join(out, 'neo-pedal')], { stdio: 'inherit' });
} else if (process.platform === 'win32') {
  const vswhere = path.join(process.env['ProgramFiles(x86)'] ?? '', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  const vs = fs.existsSync(vswhere) && execFileSync(vswhere, ['-latest', '-products', '*',
    '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'], { encoding: 'utf8' }).trim();
  if (vs) {
    const bat = path.join(out, 'compile.bat');
    fs.writeFileSync(bat, [
      '@echo off',
      `call "${path.join(vs, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat')}" || exit /b 1`,
      'cl /nologo /W3 /WX /O2 /MT /EHsc ..\\pedal-win.cpp /Fe:neo-pedal.exe /link strmiids.lib ole32.lib oleaut32.lib || exit /b 1',
    ].join('\r\n'));
    execFileSync('cmd.exe', ['/d', '/c', 'compile.bat'], { cwd: out, stdio: 'inherit' });
  } else if (process.env.CI) throw new Error('Visual Studio C++ tools not found');
  else console.warn('Visual Studio C++ tools not found: the foot pedal will not work in this build');
}
