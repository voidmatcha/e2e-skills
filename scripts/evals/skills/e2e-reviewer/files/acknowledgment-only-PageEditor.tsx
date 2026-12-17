import { useRouter } from 'next/navigation';
import { deletePage } from '../api/pages';

export function DeletePageButton({ id }: { id: number }) {
  const router = useRouter();
  async function onConfirm() {
    try {
      await deletePage(id);
    } finally {
      router.push('/admin/pages');
    }
  }
  return <ConfirmButton label="Delete" confirmLabel="OK" onConfirm={onConfirm} />;
}
