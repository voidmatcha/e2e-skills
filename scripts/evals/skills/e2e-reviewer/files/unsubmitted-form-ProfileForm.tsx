import { useFieldArray, useForm } from 'react-hook-form';

export function ProfileForm({ onSave }: { onSave: (values: unknown) => Promise<void> }) {
  const form = useForm({ defaultValues: { secondaryEmails: [] as { email: string }[] } });
  const { fields, remove } = useFieldArray({ control: form.control, name: 'secondaryEmails' });
  return (
    <form onSubmit={form.handleSubmit(onSave)}>
      <ul>
        {fields.map((field, index) => (
          <li key={field.id}>
            {field.email}
            <button type="button" onClick={() => remove(index)}>Delete</button>
          </li>
        ))}
      </ul>
      <button type="submit">Update</button>
    </form>
  );
}
