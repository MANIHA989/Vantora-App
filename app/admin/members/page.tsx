import { createAdminClient } from '@/lib/supabase/admin';
import { requireAdmin, usd } from '@/lib/auth';

export const metadata = { title: 'Admin - Members' };

type Row = {
  id: string;
  full_name: string;
  email: string;
  referral_code: string;
  role: string;
  created_at: string;
};

export default async function AdminMembersPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  await requireAdmin('/admin/members');
  const { q } = await searchParams;
  const admin = createAdminClient();

  let query = admin
    .from('profiles')
    .select('id, full_name, email, referral_code, role, created_at')
    .order('created_at', { ascending: false })
    .limit(200);
  if (q) query = query.or(`email.ilike.%${q}%,full_name.ilike.%${q}%,referral_code.ilike.%${q}%`);

  const { data: members } = await query.returns<Row[]>();

  const ids = (members ?? []).map((m) => m.id);
  const [{ data: ents }, { data: bals }] = await Promise.all([
    admin.from('entitlements').select('member_id, tier').in('member_id', ids.length ? ids : ['00000000-0000-0000-0000-000000000000']),
    admin.from('ledger').select('member_id, amount_cents').in('member_id', ids.length ? ids : ['00000000-0000-0000-0000-000000000000']),
  ]);
  const tierByMember = new Map((ents ?? []).map((e) => [e.member_id, e.tier]));
  const balByMember = new Map<string, number>();
  for (const b of bals ?? []) balByMember.set(b.member_id, (balByMember.get(b.member_id) ?? 0) + b.amount_cents);

  const TIERS = ['-', 'Beginner', 'Intermediate', 'Advanced'];

  return (
    <div className="dash-card">
      <h1>Members</h1>
      <form style={{ marginBottom: 18 }}>
        <input name="q" placeholder="Search name, email or referral code" defaultValue={q} style={{ maxWidth: 360 }} />
      </form>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Email</th>
              <th scope="col">Code</th>
              <th scope="col">Package</th>
              <th scope="col">Balance</th>
              <th scope="col">Role</th>
              <th scope="col">Joined</th>
            </tr>
          </thead>
          <tbody>
            {(members ?? []).map((m) => (
              <tr key={m.id}>
                <td data-l="Name">{m.full_name || '-'}</td>
                <td data-l="Email">{m.email}</td>
                <td data-l="Code"><code>{m.referral_code}</code></td>
                <td data-l="Package">{TIERS[tierByMember.get(m.id) ?? 0]}</td>
                <td data-l="Balance">{usd(balByMember.get(m.id) ?? 0)}</td>
                <td data-l="Role">{m.role}</td>
                <td data-l="Joined">{new Date(m.created_at).toLocaleDateString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(!members || members.length === 0) && <p className="muted">No members found.</p>}
    </div>
  );
}
