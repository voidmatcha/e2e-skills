export function RoleRow({ member, onMakeAdmin }: { member: Member; onMakeAdmin: () => void }) {
  return (
    <tr data-testid={`role-row-${member.id}`}>
      <td>{member.email}</td>
      <td>Current role: {member.role === 'admin' ? 'Admin' : 'Member'}</td>
      <td>
        <button onClick={onMakeAdmin}>Make admin</button>
        <span style={{ display: 'none' }} className="role-help">Admin can manage billing</span>
      </td>
    </tr>
  );
}
