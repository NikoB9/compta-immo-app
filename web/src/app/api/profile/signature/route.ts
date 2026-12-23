import { deleteSignature, readSignature, saveSignature, type SignatureOwner } from "@/server/documents/profile-signature";

export const runtime = "nodejs";

const ownSignature: SignatureOwner = async (_client, actorId) => actorId;

export function GET(request: Request) {
  return readSignature(request, ownSignature);
}

export function PUT(request: Request) {
  return saveSignature(request, ownSignature);
}

export function DELETE(request: Request) {
  return deleteSignature(request, ownSignature);
}
