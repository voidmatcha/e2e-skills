import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { deleteSecondaryEmail, saveProfile } from '../api/profile';

export function ProfileForm({ emails, onDeleted }: { emails: { id: string; email: string }[]; onDeleted: (id: string) => void }) {
  const form = useForm({ defaultValues: { name: '', weeklyDigest: true } });
  useEffect(() => {
    const sub = form.watch(values => saveProfile(values));
    return () => sub.unsubscribe();
  }, [form]);
  return (
    <form onSubmit={form.handleSubmit(saveProfile)}>
      <input aria-label="Name" {...form.register('name')} />
      <label><input type="checkbox" {...form.register('weeklyDigest')} /> Weekly digest</label>
      <ul>
        {emails.map(item => (
          <li key={item.id}>
            {item.email}
            <button type="button" onClick={async () => { await deleteSecondaryEmail(item.id); onDeleted(item.id); }}>Delete</button>
          </li>
        ))}
      </ul>
      <button type="submit">Update</button>
    </form>
  );
}
