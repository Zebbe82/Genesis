/** Only the developer desktop flavor supplies this server-side flag. */
export function labEnabled(): boolean {
  return process.env.GENESIS_ADMIN_LAB === "1";
}
