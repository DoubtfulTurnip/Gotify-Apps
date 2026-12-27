(globalThis as any).chrome = {
  storage: {
    local: {
      get: (_key: string, callback: (value: object) => void) => callback({}),
      set: (_value: object) => undefined,
    },
    onChanged: {addListener: () => undefined},
  },
  runtime: {id: "fixture", connect: () => ({}), onMessage:{addListener:()=>undefined}, sendMessage:(_msg:any,cb:any)=>cb?.({ok:true}), getURL:()=>"moz-extension://00000000-0000-4000-8000-000000000001/index.html"}, permissions:{contains:(_,cb)=>cb(true),request:(_,cb)=>cb(true)},
  browserAction: {setBadgeText: () => undefined},
};

// This file is required by karma.conf.js and loads recursively all the .spec and framework files

import {getTestBed} from "@angular/core/testing";
import {
  BrowserDynamicTestingModule,
  platformBrowserDynamicTesting,
} from "@angular/platform-browser-dynamic/testing";
import "zone.js/testing";

declare const require: any;

// First, initialize the Angular testing environment.
getTestBed().initTestEnvironment(
  BrowserDynamicTestingModule,
  platformBrowserDynamicTesting(),
);
