import { NextResponse } from "next/server";
import { getPublicJwks } from "@/lib/oauth-idp";

export async function GET() {
  return NextResponse.json(getPublicJwks(), {
    status: 200,
    headers: {
      "Cache-Control": "public, max-age=300",
    },
  });
}
