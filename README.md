# Super la Tif

Friends suggest a haircut with a picture and vote for one with a pledge in euros. The biggest pot at closing time wins.

Static page (`index.html`, `style.css`, `app.js`), no build step. Data lives in a Supabase Postgres database.

## Setup

1. Create a free project on [supabase.com](https://supabase.com), in an EU region.
2. Open **SQL Editor**, paste `supabase/schema.sql` and run it once.
3. In **Settings > API Keys**, copy the publishable key. Put it in `config.js` with the project URL. Never put a secret key there.
4. Serve the folder from any static host. With GitHub Pages: push to `main`, then **Settings > Pages > Deploy from a branch**. On a free GitHub plan the repository must be public.

## Running the auction

Run these in the SQL Editor. Visitors have no access to these tables.

```sql
-- Every pledge
select * from tif.pledges;

-- Who pays what for the winning cut
select * from tif.to_collect;

-- Take down an abusive cut, or bring it back with false
update tif.cuts set hidden = true where id = 3;

-- Move the closing time
update tif.settings set closes_at = '2027-01-01 20:00 Europe/Paris';
```

## How it behaves

- The database enforces the closing time and the limits: 1 to 500 euros per vote, 5 cuts per person, 200 cuts in total.
- On a tie, the oldest cut wins.
- A name belongs to the browser that signed it. Clearing the browser's data, or switching device, means signing with another name.
- Anyone with the link can sign with any free name, so check the pledges before collecting money.
- Supabase pauses free projects after a week without activity.
