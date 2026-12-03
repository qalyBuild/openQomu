import { doc, onSnapshot, runTransaction } from 'firebase/firestore'
import type { FileReadRepository, Subscriber, Unsubscribe } from '@/domain/ports'
import { getFirebaseDb } from './client'

function fileReadRef(workspaceId: string, uid: string) {
  return doc(getFirebaseDb(), 'workspaces', workspaceId, 'fileReads', uid)
}

export class FirebaseFileReadRepository implements FileReadRepository {
  subscribe(
    workspaceId: string,
    uid: string,
    callback: Subscriber<number>,
    onError: () => void,
  ): Unsubscribe {
    return onSnapshot(
      fileReadRef(workspaceId, uid),
      { includeMetadataChanges: true },
      (snapshot) => {
        // Una caché vacía no implica que aún no haya una marca en el servidor.
        if (snapshot.metadata.fromCache && !snapshot.exists()) return
        callback(snapshot.data()?.through ?? 0)
      },
      onError,
    )
  }

  async advance(workspaceId: string, uid: string, through: number): Promise<void> {
    const ref = fileReadRef(workspaceId, uid)
    await runTransaction(getFirebaseDb(), async (transaction) => {
      const snapshot = await transaction.get(ref)
      if (through > (snapshot.data()?.through ?? 0)) transaction.set(ref, { through })
    })
  }
}
