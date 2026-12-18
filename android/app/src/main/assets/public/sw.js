/**
 * Copyright 2018 Google Inc. All Rights Reserved.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *     http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// If the loader is already loaded, just stop.
if (!self.define) {
  let registry = {};

  // Used for `eval` and `importScripts` where we can't get script URL by other means.
  // In both cases, it's safe to use a global var because those functions are synchronous.
  let nextDefineUri;

  const singleRequire = (uri, parentUri) => {
    uri = new URL(uri + ".js", parentUri).href;
    return registry[uri] || (
      
        new Promise(resolve => {
          if ("document" in self) {
            const script = document.createElement("script");
            script.src = uri;
            script.onload = resolve;
            document.head.appendChild(script);
          } else {
            nextDefineUri = uri;
            importScripts(uri);
            resolve();
          }
        })
      
      .then(() => {
        let promise = registry[uri];
        if (!promise) {
          throw new Error(`Module ${uri} didn’t register its module`);
        }
        return promise;
      })
    );
  };

  self.define = (depsNames, factory) => {
    const uri = nextDefineUri || ("document" in self ? document.currentScript.src : "") || location.href;
    if (registry[uri]) {
      // Module is already loading or loaded.
      return;
    }
    let exports = {};
    const require = depUri => singleRequire(depUri, uri);
    const specialDeps = {
      module: { uri },
      exports,
      require
    };
    registry[uri] = Promise.all(depsNames.map(
      depName => specialDeps[depName] || require(depName)
    )).then(deps => {
      factory(...deps);
      return exports;
    });
  };
}
define(['./workbox-7e5eb42b'], (function (workbox) { 'use strict';

  self.skipWaiting();
  workbox.clientsClaim();
  /**
   * The precacheAndRoute() method efficiently caches and responds to
   * requests for URLs in the manifest.
   * See https://goo.gl/S9QRab
   */
  workbox.precacheAndRoute([{
    "url": "sdrpp.png",
    "revision": "6822d31a534daf10d41a467a9eb735c7"
  }, {
    "url": "pwa-maskable-512x512.png",
    "revision": "1b72b917743f5055a1419d7e7c9db53e"
  }, {
    "url": "pwa-512x512.png",
    "revision": "a78ca3d2f7f8a2470a5a1fb562f01536"
  }, {
    "url": "pwa-192x192.png",
    "revision": "a05dedf908ae57f5a23a384f0f76961c"
  }, {
    "url": "index.html",
    "revision": "41e2df0d1bf620cff8aa33bcc1efc551"
  }, {
    "url": "apple-touch-icon.png",
    "revision": "349c498c7e9518a2a57e2536623430b2"
  }, {
    "url": "assets/workbox-window.prod.es5-BBnX5xw4.js",
    "revision": null
  }, {
    "url": "assets/index-DjcnUoTn.js",
    "revision": null
  }, {
    "url": "assets/index-BiQgI0Il.css",
    "revision": null
  }, {
    "url": "apple-touch-icon.png",
    "revision": "349c498c7e9518a2a57e2536623430b2"
  }, {
    "url": "pwa-192x192.png",
    "revision": "a05dedf908ae57f5a23a384f0f76961c"
  }, {
    "url": "pwa-512x512.png",
    "revision": "a78ca3d2f7f8a2470a5a1fb562f01536"
  }, {
    "url": "pwa-maskable-512x512.png",
    "revision": "1b72b917743f5055a1419d7e7c9db53e"
  }, {
    "url": "sdrpp.png",
    "revision": "6822d31a534daf10d41a467a9eb735c7"
  }, {
    "url": "manifest.webmanifest",
    "revision": "11de9454d2f972f7d355108b1d6637a1"
  }], {});
  workbox.cleanupOutdatedCaches();
  workbox.registerRoute(new workbox.NavigationRoute(workbox.createHandlerBoundToURL("index.html")));

}));
