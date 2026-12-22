import { ConflictException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { Firestore, Transaction } from 'firebase-admin/firestore';
import { FIREBASE_FIRESTORE } from '@/infra/firebase/firebase.constants';
import { PROFILES_COLLECTION } from '@/modules/profile/infrastructure/profile.document';
import { AlertLocationConfiguration, UpdateAlertLocationDto } from './alert-location.dto';

@Injectable()
export class AlertLocationService {
  constructor(@Inject(FIREBASE_FIRESTORE) private readonly firestore: Firestore) {}

  async getConfiguration(
    uid: string,
    transaction?: Transaction,
  ): Promise<AlertLocationConfiguration> {
    const ref = this.profileRef(uid);
    const snapshot = await (transaction ? transaction.get(ref) : ref.get());
    return this.readConfiguration(snapshot.data());
  }

  async updateConfiguration(
    uid: string,
    input: UpdateAlertLocationDto,
  ): Promise<AlertLocationConfiguration> {
    const ref = this.profileRef(uid);
    return this.firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const current = this.readConfiguration(snapshot.data());
      // Check the revision before considering a no-op: a stale phone must refresh
      // and reconfirm, even if another phone happened to request the same state.
      if (input.expectedVersion !== current.version) {
        throw new ConflictException('Alert location settings changed; refresh and confirm again');
      }
      if (
        input.action === 'enable' &&
        current.designatedInstallationId !== null &&
        current.designatedInstallationId !== input.installationId
      ) {
        throw new ConflictException('Confirm replacement of the designated phone first');
      }

      const next = {
        enabled:
          input.action === 'enable' ? true : input.action === 'disable' ? false : current.enabled,
        designatedInstallationId:
          input.action === 'disable' ? current.designatedInstallationId : input.installationId,
        version: current.version,
      };
      if (
        next.enabled === current.enabled &&
        next.designatedInstallationId === current.designatedInstallationId
      ) {
        return current;
      }
      next.version += 1;
      transaction.set(ref, { alertLocationTracking: next }, { merge: true });
      return next;
    });
  }

  // Ticket 2 must call this with the authenticated UID and upload's revision.
  // No process cache: revocation, replacement and re-enabling invalidate old sessions.
  async assertCaptureAuthorized(
    uid: string,
    installationId: string,
    configurationVersion: number,
    transaction?: Transaction,
  ): Promise<AlertLocationConfiguration> {
    const current = await this.getConfiguration(uid, transaction);
    if (
      !current.enabled ||
      current.designatedInstallationId !== installationId ||
      current.version !== configurationVersion
    ) {
      throw new ForbiddenException('This phone is not authorized to supply alert locations');
    }
    return current;
  }

  private profileRef(uid: string) {
    return this.firestore.collection(PROFILES_COLLECTION).doc(uid);
  }

  private readConfiguration(
    data: FirebaseFirestore.DocumentData | undefined,
  ): AlertLocationConfiguration {
    return (
      data?.alertLocationTracking ?? {
        enabled: false,
        designatedInstallationId: null,
        version: 0,
      }
    );
  }
}
