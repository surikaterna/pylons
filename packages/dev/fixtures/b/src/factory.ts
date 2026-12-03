export async function factory(input: string): Promise<string> {
  const { format } = await import("./format.js");
  return format(input);
}
