import { expect, it } from "vitest";
import { isSameConsolePage } from "./consolePageUrl";

it.each([
  ["as stored", "https://me.example.com/oc/", true],
  ["no slash at the end", "https://me.example.com/oc", true],
  ["index.html", "https://me.example.com/oc/index.html", true],
  ["the host in capitals, spaces around it", " https://ME.example.com/oc/ ", true],
  ["the default port", "https://me.example.com:443/oc/", true],
  ["the folder in capitals", "https://me.example.com/OC/", false],
  ["another folder", "https://me.example.com/oc/next/", false],
  ["another port", "https://me.example.com:8443/oc/", false],
  ["http", "http://me.example.com/oc/", false],
  ["a query, which the station refuses", "https://me.example.com/oc/?", false],
  ["a user name, which the station refuses", "https://a@me.example.com/oc/", false],
  ["no scheme", "me.example.com/oc/", false],
  ["nothing", "", false],
])("isSameConsolePage: %s", (_what, typed, same) => {
  expect(isSameConsolePage(typed, "https://me.example.com/oc/")).toBe(same);
});
