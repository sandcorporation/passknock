export type ProtocolErrorCode = 'bad_signature' | 'expired' | 'mismatch' | 'undecryptable';

export class ProtocolError extends Error {
  readonly code: ProtocolErrorCode;

  constructor(code: ProtocolErrorCode) {
    super(code);
    this.name = 'ProtocolError';
    this.code = code;
  }
}
