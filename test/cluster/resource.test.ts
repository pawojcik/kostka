// A resource (cluster/resource.ts), with no node: it books each piece of work at the
// first time from the one asked when one of its places is free that long, never runs
// more than its capacity at once, and forgets old bookings.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Resource } from "../../src/cluster/resource.ts";

describe("a resource", () => {
  test("of capacity 1: books the first gap long enough, from the time asked", () => {
    const r = new Resource(1);
    assert.equal(r.book(0, 10), 0);
    assert.equal(r.book(20, 10), 20);
    assert.equal(r.book(0, 10), 10); // fits between 10 and 20
    assert.equal(r.book(0, 5), 30); // no gap left before 30
    assert.equal(r.book(50, 5), 50);
  });

  test("of capacity 2: two pieces at once, the third waits for the first to end", () => {
    const r = new Resource(2);
    assert.equal(r.book(0, 10), 0);
    assert.equal(r.book(0, 20), 0);
    assert.equal(r.book(0, 5), 10);
    assert.equal(r.book(0, 5), 15);
    assert.equal(r.book(12, 3), 20); // both places are busy until 20 (15..20 and 0..20)
  });

  test("forgets what ended before a time, and refuses to book before it", () => {
    const r = new Resource(1);
    r.book(0, 10);
    r.book(30, 10);
    r.forget(20);
    assert.equal(r.book(20, 10), 20, "the gap from 20 to 30 is free");
    assert.throws(() => r.book(5, 1), /before 20 ns/);
    r.forget(10); // going back changes nothing
    assert.throws(() => r.book(15, 1), /before 20 ns/);
  });

  test("its rules: a capacity of at least 1, and bookings of positive length", () => {
    assert.throws(() => new Resource(0), /capacity of at least 1/);
    assert.throws(() => new Resource(1.5), /capacity of at least 1/);
    assert.throws(() => new Resource(1).book(0, 0), /positive length/);
  });
});

describe("Resource.earliest", () => {
  test("says when a booking would start, and books nothing", () => {
    const r = new Resource(1);
    r.book(0, 10);
    assert.equal(r.earliest(0, 5), 10);
    assert.equal(r.earliest(0, 5), 10);
    assert.equal(r.book(0, 5), 10);
    assert.equal(r.earliest(0, 5), 15);
    assert.throws(() => r.earliest(0, 0), /positive length/);
  });
});
