import { withRepository } from "../withRepository";

export async function GET() {
  return withRepository(async repo => ({ repo }));
}
