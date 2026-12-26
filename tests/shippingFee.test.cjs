const shippingFee = require("../lib/shippingFee.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");

test("members ship free below the threshold", () => assert.equal(shippingFee(10, true), 0));
test("nonmembers pay below 50", () => assert.equal(shippingFee(49, false), 5));
test("nonmembers ship free at exactly 50", () => assert.equal(shippingFee(50, false), 0));
test("nonmembers ship free above 50", () => assert.equal(shippingFee(51, false), 0));
