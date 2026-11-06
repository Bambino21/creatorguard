const { spawn } = require('node:child_process');
const path = require('node:path');

const envPath = path.join(__dirname, '.env');
const envResult = require('dotenv').config({ path: envPath });
if (envResult.error) {
  throw new Error(`No se pudo cargar el archivo de entorno ${envPath}: ${envResult.error.message}`);
}

const outputFile = path.join(__dirname, 'dist', 'auditor.js');
let stopping = false;
let activeProcess;

function stop() {
  stopping = true;
  activeProcess?.kill('SIGINT');
}

process.once('SIGINT', stop);
process.once('SIGTERM', stop);

function run(command, args) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: __dirname,
      shell: process.platform === 'win32',
      stdio: 'inherit',
    });
    activeProcess = child;

    child.once('error', (error) => {
      console.error(`No se pudo ejecutar ${command}:`, error);
      resolve(1);
    });
    child.once('close', (code, signal) => {
      if (signal && !stopping) {
        console.error(`${command} terminó por la señal ${signal}.`);
      }
      resolve(code ?? 1);
    });
  }).finally(() => {
    activeProcess = undefined;
  });
}

async function arrancarContinuamente() {
  while (!stopping) {
    console.log('Compilando auditor.ts...');
    const compileCode = await run('npx', [
      'tsc',
      '--ignoreConfig',
      '--target',
      'ES2022',
      '--module',
      'CommonJS',
      '--moduleResolution',
      'Node',
      '--ignoreDeprecations',
      '6.0',
      '--esModuleInterop',
      '--skipLibCheck',
      '--types',
      'node',
      '--outDir',
      'dist',
      'auditor.ts',
    ]);

    if (stopping) {
      break;
    }

    if (compileCode !== 0) {
      console.error(`La compilación falló con código ${compileCode}.`);
    } else {
      console.log('Ejecutando dist/auditor.js...');
      const botCode = await run('node', [outputFile]);
      if (!stopping) {
        console.error(`El bot terminó con código ${botCode}.`);
      }
    }

    if (!stopping) {
      console.log('Reintentando en 10 segundos...');
      await new Promise((resolve) => setTimeout(resolve, 10_000));
    }
  }
}

arrancarContinuamente().catch((error) => {
  console.error('Error inesperado en el lanzador de CreatorGuard:', error);
  process.exitCode = 1;
});
