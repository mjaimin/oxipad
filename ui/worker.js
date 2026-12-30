// Monaco's language services run here.
self.MonacoEnvironment = { baseUrl: new URL('vendor/monaco/', self.location.href).href };
importScripts(new URL('vendor/monaco/vs/base/worker/workerMain.js', self.location.href).href);
