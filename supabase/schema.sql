create table if not exists public.courses (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  content jsonb not null,
  updated_at timestamptz not null default now()
);

create index if not exists courses_user_updated_idx
  on public.courses (user_id, updated_at desc);

alter table public.courses enable row level security;

drop policy if exists "Users can read their own courses" on public.courses;
create policy "Users can read their own courses"
  on public.courses for select
  using (auth.uid() = user_id);

drop policy if exists "Users can insert their own courses" on public.courses;
create policy "Users can insert their own courses"
  on public.courses for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users can update their own courses" on public.courses;
create policy "Users can update their own courses"
  on public.courses for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete their own courses" on public.courses;
create policy "Users can delete their own courses"
  on public.courses for delete
  using (auth.uid() = user_id);

-- Public profile images. Create the bucket once and restrict uploads to each user's folder.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 3145728, array['image/png','image/jpeg','image/webp','image/gif'])
on conflict (id) do update set public = true, file_size_limit = 3145728;

drop policy if exists "Users can upload their own avatar" on storage.objects;
create policy "Users can upload their own avatar" on storage.objects
for insert to authenticated
with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Users can update their own avatar" on storage.objects;
create policy "Users can update their own avatar" on storage.objects
for update to authenticated
using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text)
with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Avatar images are publicly readable" on storage.objects;
create policy "Avatar images are publicly readable" on storage.objects
for select to public using (bucket_id = 'avatars');
