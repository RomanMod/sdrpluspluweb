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
    "revision": "274bd2e0ba067ab96e0b8e48c03a0401"
  }, {
    "url": "pwa-maskable-512x512.png",
    "revision": "d75a65ae8f1fa36a456365e461ae7b8c"
  }, {
    "url": "pwa-512x512.png",
    "revision": "8c8d817644b1f5d9053a8948f235f24f"
  }, {
    "url": "pwa-192x192.png",
    "revision": "9a6f36e96b8e8aa8513b78e8c45af1af"
  }, {
    "url": "index.html",
    "revision": "1c68d1886590c887390fbf9e65867a09"
  }, {
    "url": "apple-touch-icon.png",
    "revision": "5dd5b7de7143b69ee495a179d0f1e456"
  }, {
    "url": "assets/workbox-window.prod.es5-BBnX5xw4.js",
    "revision": null
  }, {
    "url": "assets/index-D2qr_Sav.css",
    "revision": null
  }, {
    "url": "assets/index-CgBnWMi6.js",
    "revision": null
  }, {
    "url": "apple-touch-icon.png",
    "revision": "5dd5b7de7143b69ee495a179d0f1e456"
  }, {
    "url": "pwa-192x192.png",
    "revision": "9a6f36e96b8e8aa8513b78e8c45af1af"
  }, {
    "url": "pwa-512x512.png",
    "revision": "8c8d817644b1f5d9053a8948f235f24f"
  }, {
    "url": "pwa-maskable-512x512.png",
    "revision": "d75a65ae8f1fa36a456365e461ae7b8c"
  }, {
    "url": "sdrpp.png",
    "revision": "274bd2e0ba067ab96e0b8e48c03a0401"
  }, {
    "url": "manifest.webmanifest",
    "revision": "8c1ef35cf2d987840a497a389c25be97"
  }], {});
  workbox.cleanupOutdatedCaches();
  workbox.registerRoute(new workbox.NavigationRoute(workbox.createHandlerBoundToURL("index.html")));

}));
