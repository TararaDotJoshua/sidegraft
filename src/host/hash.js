import { createHash } from "node:crypto";

/** Lowercase hex SHA-256 of a string or Buffer. */
export const sha256 = (data) => createHash("sha256").update(data).digest("hex");
