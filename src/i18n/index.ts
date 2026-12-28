import * as app from "./app";
import * as chat from "./chat";
import * as check from "./check";
import * as coverage from "./coverage";
import * as netflow from "./netflow";
import * as netmap from "./netmap";
import * as subnet from "./subnet";
import * as tools1 from "./tools1";
import * as tools2 from "./tools2";
import * as tools3 from "./tools3";
import * as tools4 from "./tools4";
import * as wifi from "./wifi";

const parts = [app, chat, check, coverage, netflow, netmap, subnet, tools1, tools2, tools3, tools4, wifi];

export const dictionaries: Record<"uk" | "ru" | "fr", Record<string, string>> = {
  uk: Object.assign({}, ...parts.map((p) => p.uk)),
  ru: Object.assign({}, ...parts.map((p) => p.ru)),
  fr: Object.assign({}, ...parts.map((p) => p.fr)),
};
