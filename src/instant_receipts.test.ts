import { expect, test } from "bun:test";
import { Receipts } from "./instant_receipts";

test("screen acknowledgements and command receipts can race without confirming another terminal's input", () => {
  for (const screenFirst of [false, true]) {
    const receipts = new Receipts();
    const receipt = { epoch: "one", sequence: 4n };
    if (screenFirst) receipts.receive(receipt);
    receipts.delivered(3, receipt);
    if (!screenFirst) receipts.receive(receipt);
    expect(receipts.through).toBe(3);
    receipts.delivered(4, { epoch: "two", sequence: 1n });
    receipts.receive({ epoch: "one", sequence: 999n });
    expect(receipts.through).toBe(3);
    receipts.receive({ epoch: "two", sequence: 1n });
    expect(receipts.through).toBe(4);
  }
});

test("delivered_through tracks command replies separately from settling acknowledgements", () => {
  const receipts = new Receipts();
  expect(receipts.active).toBe(false);
  expect(receipts.delivered_through).toBe(0);
  receipts.delivered(5, { epoch: "one", sequence: 5n });
  expect(receipts.active).toBe(true);
  expect(receipts.delivered_through).toBe(5);
  expect(receipts.through).toBe(0);
  receipts.receive({ epoch: "one", sequence: 3n });
  expect(receipts.through).toBe(0);
  receipts.receive({ epoch: "one", sequence: 5n });
  expect(receipts.through).toBe(5);
});
