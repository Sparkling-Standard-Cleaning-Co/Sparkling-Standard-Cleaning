-- Multi-location expansion: Tampa Bay operating configuration, employee branch
-- assignments and personal dispatch origins. Additive only; no operational
-- records are deleted or rewritten and Tampa remains in setup/inactive until
-- the owner completes readiness through the admin workspace.

PRAGMA foreign_keys = ON;

ALTER TABLE branches ADD COLUMN manager_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL;
ALTER TABLE branches ADD COLUMN gbp_profile_id TEXT NOT NULL DEFAULT '';
ALTER TABLE branches ADD COLUMN gbp_maps_url TEXT NOT NULL DEFAULT '';
ALTER TABLE branches ADD COLUMN planning_crews INTEGER NOT NULL DEFAULT 1
  CHECK (planning_crews BETWEEN 0 AND 20);
ALTER TABLE branches ADD COLUMN holidays_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE branches ADD COLUMN origin_verified_at TEXT;
ALTER TABLE branches ADD COLUMN launch_ready_at TEXT;

ALTER TABLE team_members ADD COLUMN dispatch_personal_origin_eligible INTEGER NOT NULL DEFAULT 1
  CHECK (dispatch_personal_origin_eligible IN (0,1));
ALTER TABLE team_members ADD COLUMN dispatch_preferred_origin TEXT NOT NULL DEFAULT 'registered'
  CHECK (dispatch_preferred_origin IN ('branch','registered','alternate'));
ALTER TABLE team_members ADD COLUMN dispatch_address_verified_at TEXT;

CREATE TABLE IF NOT EXISTS team_member_branches (
  team_member_id TEXT NOT NULL REFERENCES team_members(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (team_member_id, branch_id)
);

CREATE INDEX IF NOT EXISTS idx_team_member_branches_branch
  ON team_member_branches(branch_id, team_member_id);

INSERT OR IGNORE INTO team_member_branches (team_member_id, branch_id)
SELECT id, branch_id FROM team_members WHERE branch_id IS NOT NULL;

-- Owner-confirmed initial staffing: Hayli's existing employee identity is
-- eligible for Tampa Bay as well as Pensacola. No duplicate staff/user row.
INSERT OR IGNORE INTO team_member_branches (team_member_id, branch_id)
SELECT id, 'branch_tampa' FROM team_members
WHERE status = 'active'
  AND (booking_resource_id = 'hayli' OR lower(email) = 'owner@sparkling-standard.com');

-- Ensure the approved 132-ZCTA Tampa territory registry is present on fresh and production databases.
UPDATE branches
SET service_area_json = '{"zips":["33503","33510","33511","33523","33525","33527","33530","33534","33540","33541","33542","33543","33544","33545","33547","33548","33549","33550","33556","33558","33559","33563","33565","33566","33567","33569","33570","33572","33573","33574","33576","33578","33579","33584","33592","33594","33596","33597","33598","33602","33603","33604","33605","33606","33607","33609","33610","33611","33612","33613","33614","33615","33616","33617","33618","33619","33620","33621","33624","33625","33626","33629","33634","33635","33637","33647","33701","33702","33703","33704","33705","33706","33707","33708","33709","33710","33711","33712","33713","33714","33715","33716","33744","33755","33756","33759","33760","33761","33762","33763","33764","33765","33767","33770","33771","33772","33773","33774","33776","33777","33778","33781","33782","33785","33786","33809","33810","33849","33860","34610","34637","34638","34639","34652","34653","34654","34655","34667","34668","34669","34677","34679","34681","34683","34684","34685","34688","34689","34690","34691","34695","34698"],"states":["FL"]}'
WHERE id = 'branch_tampa'
  AND (json_array_length(json_extract(service_area_json, '$.zips')) = 0);

-- Owner-confirmed initial manager: the active owner account manages Tampa.
UPDATE branches
SET manager_admin_user_id = (
  SELECT id FROM admin_users
  WHERE status = 'active' AND role_id = 'owner'
  ORDER BY created_at ASC LIMIT 1
)
WHERE id = 'branch_tampa' AND manager_admin_user_id IS NULL;

-- Owner-confirmed Tampa baseline: reuse business phone/email, same published
-- hours, approved services and editable 20-mile starting travel limit. Initial
-- dispatch origin is the verified Ridge Rd & US-19 intersection (Pasco County,
-- internal travel reference only; not a public address or GBP location).
UPDATE branches
SET public_phone = CASE WHEN trim(public_phone) = '' THEN '(850) 426-8479' ELSE public_phone END,
    public_email = CASE WHEN trim(public_email) = '' THEN 'customer-service@sparkling-standard.com' ELSE public_email END,
    region_label = CASE WHEN trim(region_label) = '' THEN 'Pensacola and Surrounding Communities' ELSE region_label END,
    travel_limit_miles = COALESCE(travel_limit_miles, 45),
    planning_crews = 2,
    origin_verified_at = CASE
      WHEN origin_lat IS NOT NULL AND origin_lng IS NOT NULL THEN COALESCE(origin_verified_at, CURRENT_TIMESTAMP)
      ELSE origin_verified_at
    END
WHERE id = 'branch_pensacola';

UPDATE branches
SET public_phone = CASE WHEN trim(public_phone) = '' THEN '(850) 426-8479' ELSE public_phone END,
    public_email = CASE WHEN trim(public_email) = '' THEN 'customer-service@sparkling-standard.com' ELSE public_email END,
    hours_json = CASE
      WHEN trim(hours_json) = '' OR trim(hours_json) = '{}' OR trim(hours_json) = '{"label":"By appointment after launch"}'
      THEN '{"label":"Seven days a week, 7:00 a.m. - 7:00 p.m.","workdayStart":"07:00","workdayEnd":"19:00","workdays":[0,1,2,3,4,5,6],"holidays":[]}'
      ELSE hours_json
    END,
    services_json = '{"residential":"bookable","str":"estimate_enabled","commercial":"estimate_enabled","church":"estimate_enabled"}',
    travel_limit_miles = COALESCE(travel_limit_miles, 20),
    planning_crews = 0,
    address_line1 = CASE WHEN trim(address_line1) = '' THEN 'Ridge Road & US Highway 19' ELSE address_line1 END,
    city = 'Port Richey',
    state = CASE WHEN trim(state) = '' THEN 'FL' ELSE state END,
    postal_code = CASE WHEN trim(postal_code) = '' THEN '34668' ELSE postal_code END,
    origin_lat = COALESCE(origin_lat, 28.2804511),
    origin_lng = COALESCE(origin_lng, -82.7172131),
    origin_place_id = COALESCE(origin_place_id, ''),
    origin_verified_at = COALESCE(origin_verified_at, CURRENT_TIMESTAMP),
    launch_note = CASE
      WHEN trim(launch_note) = '' OR launch_note LIKE 'Tampa Bay is preparing for a future launch%'
      THEN 'Tampa Bay is configured for launch readiness. Public booking and pricing remain disabled until the owner completes readiness and activates the branch.'
      ELSE launch_note
    END
WHERE id = 'branch_tampa';

UPDATE branches
SET hours_json = '{"label":"Seven days a week, 7:00 a.m. - 7:00 p.m.","workdayStart":"07:00","workdayEnd":"19:00","workdays":[0,1,2,3,4,5,6],"holidays":[]}'
WHERE id = 'branch_pensacola'
  AND (trim(hours_json) = '{}' OR trim(hours_json) = '' OR trim(hours_json) = '{"label":"Seven days a week, 7:00 a.m. - 7:00 p.m."}');
