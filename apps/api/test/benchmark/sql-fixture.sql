-- Structural data for query plans only. No position is restored or sent to a model.
create function pg_temp.fixture(kind text, n integer) returns uuid
  language sql immutable as $$ select md5(kind || n::text)::uuid $$;

insert into "user" (id, name, email)
select pg_temp.fixture('user', n), '', n || '@example.test' from generate_series(1, 10001) n;
insert into profiles (user_id, username, username_normalized)
select pg_temp.fixture('user', n), 'Player' || n, 'player' || n from generate_series(1, 10001) n;

insert into guest_sessions (id, token_hash, created_at, last_seen_at, expires_at)
select pg_temp.fixture('guest', n), repeat(md5(n::text), 2), now() - interval '3 days',
       now() - interval '2 days', now() + case when n <= 5000 then -1 else 1 end * interval '1 day'
from generate_series(1, 10000) n;

-- A frequent player, a long tail of account owners and some guest games.
insert into games (id, owner_user_id, owner_guest_session_id, mode, state, result,
                   termination_reason, fen, pgn, updated_at)
select pg_temp.fixture('solo', n),
       case when n <= 80 then pg_temp.fixture('user', 1)
            when n % 5 <> 0 then pg_temp.fixture('user', 2 + n % 9999) end,
       case when n > 80 and n % 5 = 0 then pg_temp.fixture('guest', 1 + n % 10000) end,
       (case when n % 3 = 0 then 'ai_vs_human' else 'ai_vs_ai' end)::ai_game_mode,
       'completed', '1-0', 'checkmate', repeat('f', 64), repeat('p', 500),
       timestamptz '2026-01-01' - n * interval '1 minute'
from generate_series(1, 60000) n;

insert into games (id, owner_user_id, mode, state, result, termination_reason, fen, pgn, updated_at)
select pg_temp.fixture('live', n), pg_temp.fixture('user', n), 'ai_vs_ai',
       (case when n % 4 = 0 then 'paused' else 'active' end)::game_state,
       '*', null, repeat('f', 64), '*', timestamptz '2026-02-01' + (n / 5) * interval '1 microsecond'
from generate_series(1, 1000) n;

insert into game_slots (game_id, user_id, scope)
select id, owner_user_id, 'ordinary' from games where state in ('active', 'paused');

insert into ai_controllers (game_id, controller_id, expires_at)
select pg_temp.fixture('live', n), pg_temp.fixture('controller', n),
       now() + case when n <= 40 then -1 else 1 end * interval '1 day'
from generate_series(11, 1000) n;

insert into game_participants (game_id, color, seat_type, user_id, guest_session_id, provider, model_id, parameters)
select id, color, (case when human then 'human' else 'ai' end)::seat_type,
       case when human then owner_user_id end, case when human then owner_guest_session_id end,
       case when not human then 'openai'::ai_provider end, case when not human then 'fixture' end,
       case when not human then '{}'::jsonb end
from games cross join unnest(enum_range(null::chess_color)) color
cross join lateral (select mode = 'ai_vs_human' and color = 'white' as human) seat;

-- The first 32 rooms have only an expired guest left. The final 32 have one account left.
create temporary table room_fixture as
select n, pg_temp.fixture('room', n) as id,
       pg_temp.fixture('user', case when n > 19968 then 10001 else 1 + (n-1) % 10000 end) as owner,
       case when n <= 32 then pg_temp.fixture('guest', 1)
            when n <= 4000 then pg_temp.fixture('guest', n) end as guest,
       case when n between 10002 and 10041 then pg_temp.fixture('user', 1)
            when n between 4001 and 19968 then pg_temp.fixture('user', 1 + n % 10000) end as peer
from generate_series(1, 20000) n;

insert into games (id, owner_user_id, mode, state, result, termination_reason, fen, pgn, updated_at)
select id, owner, 'human_vs_human', 'aborted', '*', 'aborted', repeat('f', 64), repeat('p', 200),
       timestamptz '2026-01-01' - (n % 10000) * interval '1 minute'
from room_fixture;

insert into rooms (game_id, owner_color, state, joined_at)
select id, 'white', 'joined', now() from room_fixture;
insert into game_participants (game_id, color, seat_type, user_id, guest_session_id)
select id, 'white'::chess_color, 'human'::seat_type, owner, null::uuid from room_fixture
union all
select id, 'black', 'human', peer, guest from room_fixture;

insert into room_history_access (game_id, user_id)
select id, owner from room_fixture where n > 32
union all
select id, peer from room_fixture where peer is not null;

insert into room_creation_operations (user_id, operation_id, issued_at, expires_at, state, owner_color, game_id)
select owner, pg_temp.fixture('operation', n), now(), now() + interval '10 minutes',
       case when n <= 8000 then 'consumed' else 'pending' end,
       case when n <= 8000 then 'white'::chess_color end, case when n <= 8000 then id end
from room_fixture where n <= 10000;

create temporary table pending as select owner, id from room_fixture where n between 8001 and 8500;

-- A 220-ply telemetry target among 999 other AI games, with one retry every tenth ply.
create temporary table turn_fixture as
select pg_temp.fixture('turn', n * 1000 + ply) id, pg_temp.fixture('solo', n) game_id, ply
from generate_series(1, 1500) n
cross join lateral generate_series(1, case when n = 1 then 220 else 100 end) ply
where n % 3 <> 0;

insert into moves (game_id, ply, uci, san, fen, command_id, version)
select game_id, ply, 'e2e4', 'e4', repeat('f', 64), id, ply from turn_fixture
union all
select id, ply, 'e2e4', 'e4', repeat('f', 64), pg_temp.fixture('move', ply), ply
from room_fixture cross join generate_series(1, 20) ply where n <= 32 or n > 19968;
insert into game_commands (game_id, command_id, kind, version)
select game_id, command_id, 'move', version from moves;

insert into ai_turns (id, game_id, ply, color, invalid_output_count, attempt_count, accepted_move_ply)
select id, game_id, ply,
       (case when ply % 2 = 1 then 'white' else 'black' end)::chess_color,
       (ply % 10 = 0)::int, 1 + (ply % 10 = 0)::int, ply
from turn_fixture;

insert into model_invocations (id, turn_id, attempt_number, reservation_id, command_id, expected_version,
                               provider, model_id, effective_parameters, outcome, error_code, error_reason, duration_ms, turn_elapsed_ms,
                               pricing_unavailable_reason, cost_unavailable_reason)
select pg_temp.fixture(id::text, attempt), id, attempt, id, id, ply - 1, 'openai', 'fixture', '{}',
       case when attempt = attempt_count then 'accepted' else 'model_invalid' end,
       case when attempt < attempt_count then 'model_invalid' end,
       case when attempt < attempt_count then 'illegal_move' end, 100, 100 * attempt, 'model_price_unknown', 'model_price_unknown'
from ai_turns cross join lateral generate_series(1, attempt_count) attempt;
