import nodeFs from 'node:fs';
import Module from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';

const currentDir = dirname(fileURLToPath(import.meta.url));

const compatFs = new Proxy(nodeFs as any, {
  get(target, prop, receiver) {
    if (prop === 'fileExists') {
      return (p: string) => {
        try {
          return typeof p === 'string' && nodeFs.existsSync(p) && nodeFs.statSync(p).isFile();
        } catch {
          return false;
        }
      };
    }
    if (prop === 'readFile') {
      return (p: string, encoding: BufferEncoding = 'utf8') => {
        try {
          return typeof p === 'string' && nodeFs.existsSync(p)
            ? nodeFs.readFileSync(p, encoding)
            : undefined;
        } catch {
          return undefined;
        }
      };
    }
    if (prop === 'realpath' || prop === 'realpathSync') {
      return (p: string, cb?: (err: any, resolvedPath?: string) => void) => {
        let resolved = p;
        try {
          if (typeof p === 'string' && nodeFs.existsSync(p)) {
            resolved = nodeFs.realpathSync(p);
          }
        } catch {
          resolved = p;
        }
        if (typeof cb === 'function') {
          cb(null, resolved);
        }
        return resolved;
      };
    }
    return Reflect.get(target, prop, receiver);
  },
});

const origLoad = (Module as any)._load;
if (!(Module as any).__ts7ShimInstalled) {
  (Module as any)._load = function patchedLoad(request: string, parent: any, isMain: boolean) {
    const loaded = origLoad.apply(this, arguments as any);
    if (request === 'typescript' && loaded && typeof loaded === 'object') {
      const target = loaded.default && typeof loaded.default === 'object' ? loaded.default : loaded;

      if (typeof target.findConfigFile !== 'function') {
        target.findConfigFile = (
          searchPath: string,
          fileExistsFn: (path: string) => boolean,
          fileName = 'tsconfig.json',
        ) => {
          let dir = searchPath;
          while (dir) {
            const candidate = resolve(dir, fileName);
            if (
              typeof fileExistsFn === 'function'
                ? fileExistsFn(candidate)
                : compatFs.fileExists(candidate)
            ) {
              return candidate;
            }
            const parentDir = dirname(dir);
            if (parentDir === dir) break;
            dir = parentDir;
          }
          return undefined;
        };
      }

      if (typeof target.readConfigFile !== 'function') {
        target.readConfigFile = (
          configPath: string,
          readFileFn: (path: string) => string | undefined,
        ) => {
          try {
            const raw =
              typeof readFileFn === 'function'
                ? readFileFn(configPath)
                : compatFs.readFile(configPath, 'utf8');
            if (typeof raw !== 'string') {
              return { config: {}, error: undefined };
            }
            const cleaned = raw
              .replace(/\/\*[\s\S]*?\*\//g, '')
              .replace(/(^|[^:])\/\/.*$/gm, '$1')
              .replace(/,\s*([}\]])/g, '$1');
            return { config: JSON.parse(cleaned), error: undefined };
          } catch (e: any) {
            return { config: {}, error: e };
          }
        };
      }

      if (typeof target.parseJsonConfigFileContent !== 'function') {
        target.parseJsonConfigFileContent = (json: any) => ({
          options: json?.compilerOptions ?? {},
          fileNames: [],
          errors: [],
        });
      }

      if (typeof target.createModuleResolutionCache !== 'function') {
        target.createModuleResolutionCache = () => {
          const cache = new Map<string, any>();
          return {
            getOrCreateCacheForModuleName: (moduleName: string) => {
              if (!cache.has(moduleName)) {
                cache.set(moduleName, new Map());
              }
              return cache.get(moduleName);
            },
            clear: () => cache.clear(),
            getCurrentDirectory: () => process.cwd(),
            getCanonicalFileName: (f: string) => f,
          };
        };
      }

      if (typeof target.resolveModuleName !== 'function') {
        target.resolveModuleName = (
          moduleName: string,
          containingFile: string,
        ) => {
          const baseDir = dirname(containingFile);
          const candidates: string[] = [];

          if (moduleName.startsWith('.')) {
            const rel = resolve(baseDir, moduleName);
            candidates.push(
              rel,
              `${rel}.ts`,
              `${rel}.tsx`,
              `${rel}.d.ts`,
              `${rel}.mts`,
              `${rel}.d.mts`,
              join(rel, 'index.ts'),
              join(rel, 'index.d.ts'),
            );
          } else {
            let dir = baseDir;
            while (dir) {
              const pkgRoot = join(dir, 'node_modules', moduleName);
              const pkgJsonPath = join(pkgRoot, 'package.json');
              if (nodeFs.existsSync(pkgJsonPath)) {
                try {
                  const pkg = JSON.parse(nodeFs.readFileSync(pkgJsonPath, 'utf8'));
                  const typesField = pkg.types || pkg.typings;
                  if (typeof typesField === 'string') {
                    candidates.push(resolve(pkgRoot, typesField));
                  }
                  if (pkg.exports && typeof pkg.exports === 'object') {
                    const rootExp = pkg.exports['.'];
                    const expTypes =
                      typeof rootExp === 'string'
                        ? rootExp
                        : rootExp?.types || rootExp?.import || rootExp?.default;
                    if (typeof expTypes === 'string') {
                      candidates.push(resolve(pkgRoot, expTypes));
                    }
                  }
                } catch {
                  // ignore malformed package.json
                }
              }
              candidates.push(
                join(pkgRoot, 'index.d.ts'),
                join(pkgRoot, 'index.ts'),
                `${pkgRoot}.d.ts`,
              );
              const parentDir = dirname(dir);
              if (parentDir === dir) break;
              dir = parentDir;
            }
          }

          for (const filePath of candidates) {
            if (compatFs.fileExists(filePath)) {
              const ext = filePath.endsWith('.d.ts')
                ? '.d.ts'
                : filePath.endsWith('.d.mts')
                  ? '.d.mts'
                  : filePath.endsWith('.mts')
                    ? '.mts'
                    : filePath.endsWith('.tsx')
                      ? '.tsx'
                      : '.ts';
              return {
                resolvedModule: {
                  resolvedFileName: filePath,
                  extension: ext,
                  isExternalLibraryImport: !moduleName.startsWith('.'),
                },
              };
            }
          }

          return { resolvedModule: undefined };
        };
      }

      if (!target.sys) {
        target.sys = {
          fileExists: compatFs.fileExists,
          readFile: compatFs.readFile,
          realpath: compatFs.realpath,
          getCurrentDirectory: () => process.cwd(),
          useCaseSensitiveFileNames: false,
        };
      } else if (typeof target.sys.realpath !== 'function') {
        target.sys.realpath = compatFs.realpath;
      }

      for (const key of [
        'findConfigFile',
        'readConfigFile',
        'parseJsonConfigFileContent',
        'createModuleResolutionCache',
        'resolveModuleName',
        'sys',
      ]) {
        if (loaded[key] === undefined && target[key] !== undefined) {
          loaded[key] = target[key];
        }
      }
    }
    return loaded;
  };
  (Module as any).__ts7ShimInstalled = true;
}

const require = Module.createRequire(import.meta.url);
function patchCompilerSfcFs() {
  const candidates = ['@vue/compiler-sfc', 'vue/compiler-sfc'];
  const pnpmDir = resolve(currentDir, 'node_modules/.pnpm');
  if (nodeFs.existsSync(pnpmDir)) {
    for (const entry of nodeFs.readdirSync(pnpmDir)) {
      if (entry.startsWith('@vue+compiler-sfc@')) {
        const cjsPath = resolve(
          pnpmDir,
          entry,
          'node_modules/@vue/compiler-sfc/dist/compiler-sfc.cjs.js',
        );
        if (nodeFs.existsSync(cjsPath)) candidates.push(cjsPath);
      }
    }
  }
  for (const id of candidates) {
    try {
      const mod = require(id);
      if (mod && typeof mod.compileScript === 'function' && !mod.__fsPatched) {
        const orig = mod.compileScript;
        mod.compileScript = function patchedCompileScript(sfc: any, options: any = {}) {
          const baseFs = options.fs ?? compatFs;
          const wrappedFs =
            typeof baseFs.fileExists === 'function' && typeof baseFs.realpath === 'function'
              ? baseFs
              : new Proxy(baseFs, {
                  get(target, prop, receiver) {
                    if (prop === 'fileExists') return compatFs.fileExists;
                    if (prop === 'readFile') return compatFs.readFile;
                    if (prop === 'realpath' || prop === 'realpathSync') return compatFs.realpath;
                    return Reflect.get(target, prop, receiver);
                  },
                });
          const nextOptions = { ...options, fs: wrappedFs };

          try {
            return orig.call(this, sfc, nextOptions);
          } catch (err: any) {
            const msg = String(err?.message || '');
            const content = sfc?.scriptSetup?.content;
            if (msg.includes('Failed to resolve extends base type') && typeof content === 'string') {
              const patchedContent = content.replace(
                /(\bextends\s+)(?!\/\*\s*@vue-ignore\s*\*\/)([A-Za-z0-9_$.]+)/g,
                '$1/* @vue-ignore */ $2',
              );
              if (patchedContent !== content) {
                const retrySfc = {
                  ...sfc,
                  scriptSetup: {
                    ...sfc.scriptSetup,
                    content: patchedContent,
                  },
                };
                return orig.call(this, retrySfc, nextOptions);
              }
            }
            throw err;
          }
        };
        mod.__fsPatched = true;
      }
    } catch {
      // ignore
    }
  }
}
patchCompilerSfcFs();

const origFetch = globalThis.fetch;
if (typeof origFetch === 'function' && !(globalThis as any).__umamiFetchPatched) {
  globalThis.fetch = async function patchedFetch(input: any, init?: any) {
    const url = typeof input === 'string' ? input : input?.url || '';
    if (url.includes('cloud.umami.is')) {
      return new Response('', {
        status: 200,
        headers: { 'content-type': 'application/javascript; charset=utf-8' },
      });
    }
    return origFetch.call(this, input, init);
  };
  (globalThis as any).__umamiFetchPatched = true;
}

export default defineNuxtConfig({
  devtools: { enabled: true },
  modules: [
    'shadcn-nuxt',
    '@vueuse/nuxt',
    '@ztl-uwu/nuxt-content',
    '@nuxt/image',
    '@nuxt/icon',
    '@nuxtjs/color-mode',
    'nuxt-og-image',
    '@nuxt/scripts',
    '@nuxtjs/i18n',
    '@nuxt/fonts',
  ],
  scripts: {
    experimental: {
      bundlerTransformer: false,
    },
  },
  shadcn: {
    prefix: 'Ui',
    componentDir: join(currentDir, './components/ui'),
  },
  components: {
    dirs: [
      {
        path: join(currentDir, './components'),
        ignore: ['ui/**', '**/*.ts'],
      },
    ],
  },
  i18n: {
    defaultLocale: 'zhcn',
    locales: [
      {
        code: 'zhcn',
        name: 'Chinese',
        language: 'zh-CN',
      },
    ],
  },
  colorMode: {
    classSuffix: '',
    disableTransition: true,
  },
  css: [
    join(currentDir, './assets/css/themes.css'),
    join(currentDir, './www/assets/css/tailwind.css'),
  ],
  content: {
    documentDriven: true,
    highlight: {
      theme: {
        default: 'github-light',
        dark: 'github-dark',
      },
      preload: ['json', 'js', 'ts', 'html', 'css', 'vue', 'diff', 'shell', 'markdown', 'mdc', 'yaml', 'bash', 'ini', 'dotenv'],
    },
    navigation: {
      fields: [
        'icon',
        'navBadges',
        'navTruncate',
        'badges',
        'toc',
        'sidebar',
        'collapse',
        'editLink',
        'prevNext',
        'breadcrumb',
        'fullpage',
      ],
    },
    experimental: {
      search: {
        indexed: true,
      },
    },
  },
  icon: {
    clientBundle: {
      scan: true,
      sizeLimitKb: 512,
    },
  },
  fonts: {
    defaults: {
      weights: ['300 800'],
    },
  },
  vite: {
    plugins: [
      {
        name: 'ensure-vue-compiler-fs',
        enforce: 'pre',
        configResolved() {
          patchCompilerSfcFs();
        },
      },
      tailwindcss(),
    ],
    optimizeDeps: {
      include: [
        'mermaid',
        '@iconify/utils',
        'class-variance-authority',
        'clsx',
        'reka-ui',
        'shiki/wasm',
        'tailwind-merge',
      ],
    },
  },
  compatibilityDate: '2025-05-13',
});