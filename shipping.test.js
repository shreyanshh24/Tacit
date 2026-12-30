const shipping = require("./shipping");
test("members ship free", () => expect(shipping(12, true)).toBe(0));
test("below threshold", () => expect(shipping(49)).toBe(5));
test("exact threshold", () => expect(shipping(50)).toBe(0));
test("above threshold", () => expect(shipping(51)).toBe(0));
