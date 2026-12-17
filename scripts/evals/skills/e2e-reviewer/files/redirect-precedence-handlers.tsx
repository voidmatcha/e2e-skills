import { useRouter } from 'next/navigation';
import { archiveProject, deleteBranch } from '../api';

export function DeleteBranchButton({ id }: { id: number }) {
  const router = useRouter();
  async function onDelete() {
    try {
      await deleteBranch(id);
    } catch {
      // ignored: the list page shows whatever is left
    } finally {
      router.push('/branches');
    }
  }
  return <button onClick={onDelete}>Delete branch</button>;
}

export function ArchiveProjectButton({ id, onError }: { id: number; onError: (e: unknown) => void }) {
  const router = useRouter();
  async function onArchive() {
    try {
      await archiveProject(id);
      router.push('/projects');
    } catch (e) {
      onError(e);
    }
  }
  return <button onClick={onArchive}>Archive project</button>;
}
