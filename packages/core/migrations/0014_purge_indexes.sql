-- Deleting a lane, board or file makes PostgreSQL look up the notes and lanes pointing at it; the
-- indexes on those columns leave the trash out, so the purge read whole tables (lanes.cover_id: 0002).
CREATE INDEX notes_lane_idx ON notes (lane_id);
CREATE INDEX notes_attachment_idx ON notes (attachment_id) WHERE attachment_id IS NOT NULL;
CREATE INDEX lanes_board_idx ON lanes (board_id);
