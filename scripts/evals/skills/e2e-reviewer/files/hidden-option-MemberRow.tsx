export function MemberRow({ member, onRoleChange }: { member: Member; onRoleChange: (role: string) => void }) {
  return (
    <tr data-testid={`member-row-${member.id}`}>
      <td>{member.email}</td>
      <td>
        <span data-testid="role-badge">{member.role === 'admin' ? 'Admin' : 'Member'}</span>
        <select className="sr-only" aria-label="Role" value={member.role} onChange={e => onRoleChange(e.target.value)}>
          <option value="admin">Admin</option>
          <option value="member">Member</option>
        </select>
      </td>
    </tr>
  );
}
