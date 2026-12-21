/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { resolveSidebarIdentity } from "../sidebar";

test("renders identity from the /api/auth/me profile while data.users is empty", () => {
  // The /api/auth/me profile (snake_case profiles row) resolves fast and
  // independently of the heavy /api/database payload. Even with NO users[0],
  // the sidebar must show the real identity, never blank "User".
  const profile = {
    display_name: "Casey Nguyen",
    first_name: "Casey",
    profile_color: "linear-gradient(135deg,#f00,#00f)",
    profile_memoji: "lol",
  };

  const identity = resolveSidebarIdentity(profile, undefined); // users=[]

  assert.equal(identity.name, "Casey Nguyen");
  assert.equal(identity.firstName, "Casey");
  assert.equal(identity.profileColor, "linear-gradient(135deg,#f00,#00f)");
  assert.equal(identity.profileMemoji, "lol");
});

test("profile PREFERRED over the database users[0] payload", () => {
  const profile = {
    display_name: "Profile Name",
    first_name: "Prof",
    profile_color: "#profile",
    profile_memoji: "sup",
  };
  const user = {
    name: "DB Name",
    firstName: "DB",
    profileColor: "#database",
    profileMemoji: "wth",
  };

  const identity = resolveSidebarIdentity(profile, user);

  assert.equal(identity.name, "Profile Name");
  assert.equal(identity.firstName, "Prof");
  assert.equal(identity.profileColor, "#profile");
  assert.equal(identity.profileMemoji, "sup");
});

test("falls back to database users[0] when the profile has not loaded", () => {
  const user = {
    name: "DB Name",
    firstName: "DB",
    profileColor: "#database",
    profileMemoji: "wth",
  };

  const identity = resolveSidebarIdentity(null, user);

  assert.equal(identity.name, "DB Name");
  assert.equal(identity.firstName, "DB");
  assert.equal(identity.profileColor, "#database");
  assert.equal(identity.profileMemoji, "wth");
});

test("blanks to 'User' only when neither source has a name", () => {
  const identity = resolveSidebarIdentity(null, undefined);
  assert.equal(identity.name, "User");
  assert.equal(identity.firstName, "User");
  assert.equal(identity.profileColor, undefined);
  assert.equal(identity.profileMemoji, undefined);
});

test("empty-string profile fields fall through instead of blanking", () => {
  const profile = {
    display_name: "",
    first_name: "   ",
    profile_color: "",
    profile_memoji: null,
  };
  const user = {
    name: "DB Name",
    firstName: "DB",
    profileColor: "#database",
    profileMemoji: "lol",
  };

  const identity = resolveSidebarIdentity(profile, user);

  assert.equal(identity.name, "DB Name");
  assert.equal(identity.firstName, "DB");
  assert.equal(identity.profileColor, "#database");
  assert.equal(identity.profileMemoji, "lol");
});
