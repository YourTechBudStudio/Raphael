/** Public background-transfer infrastructure entry point. Metro resolves `./driver` to `.ts` or `.web.ts`. */

export { BACKGROUND_TRANSFER_SUPPORTED, backgroundTransfer } from './driver';
export type {
  BackgroundTransferPort,
  FrozenJob,
  FrozenJobFile,
  TransferEvent,
  TransferJob,
  TransferJobResult,
} from './port';
