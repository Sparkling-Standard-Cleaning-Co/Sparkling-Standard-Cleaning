-- Tampa Bay final production activation and operational-review booking intake.
--
-- Additive schema first, then owner-approved Tampa Bay configuration. No
-- existing business record is deleted or rewritten.

PRAGMA foreign_keys = ON;

ALTER TABLE branches ADD COLUMN travel_enforcement_mode TEXT NOT NULL DEFAULT 'block';
ALTER TABLE branches ADD COLUMN travel_warning_miles REAL;
ALTER TABLE branches ADD COLUMN travel_critical_miles REAL;

ALTER TABLE booking_requests ADD COLUMN assignment_status TEXT NOT NULL DEFAULT '';
ALTER TABLE booking_requests ADD COLUMN review_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE booking_requests ADD COLUMN travel_distance_miles REAL;
ALTER TABLE booking_requests ADD COLUMN travel_duration_minutes INTEGER;
ALTER TABLE booking_requests ADD COLUMN travel_warning_level TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_booking_requests_review
  ON booking_requests(assignment_status, status, start_at);

-- Preserve Pensacola's existing blocking travel policy.
UPDATE branches
SET travel_enforcement_mode = 'block',
    travel_warning_miles = COALESCE(travel_warning_miles, 45),
    travel_critical_miles = COALESCE(travel_critical_miles, 45)
WHERE id = 'branch_pensacola';

-- Owner-authorized Tampa Bay activation and verified public profile links.
-- The private dispatch origin remains unchanged. The approved ZCTA registry
-- contains only ZCTAs whose majority land area is in Pasco, Pinellas or
-- Hillsborough County (ZCTAs dominated by Polk, Sumter or Manatee are removed).
UPDATE branches
SET name = 'Tampa Bay',
    status = 'active',
    lifecycle_status = 'live',
    launch_note = '',
    launch_ready_at = COALESCE(launch_ready_at, CURRENT_TIMESTAMP),
    gbp_status = 'prepared',
    gbp_profile_id = 'ChIJi_Vpj_skGSsRgFv1McDwZ8g',
    gbp_url = 'https://share.google/SENvgzIz7X3eXf5mS',
    gbp_maps_url = 'https://www.google.com/maps/place/Sparkling+Standard+Cleaning+Co.+-+Tampa/@28.0323,-82.5381859,9z/data=!3m1!4b1!4m6!3m5!1s0x2b1924fb8f69f58b:0xc867f0c031f55b80!8m2!3d28.0323!4d-82.538186!16s%2Fg%2F11_2pzzjxx',
    review_url = 'https://g.page/r/CYBb9THA8GfIEBM/review',
    review_requests_enabled = 0,
    travel_limit_miles = NULL,
    travel_enforcement_mode = 'warn',
    travel_warning_miles = 25,
    travel_critical_miles = 50,
    service_area_json = '{"zips":["33503","33510","33511","33523","33525","33527","33530","33534","33540","33541","33542","33543","33544","33545","33547","33548","33549","33550","33556","33558","33559","33563","33565","33566","33567","33569","33570","33572","33573","33574","33576","33578","33579","33584","33592","33594","33596","33598","33602","33603","33604","33605","33606","33607","33609","33610","33611","33612","33613","33614","33615","33616","33617","33618","33619","33620","33621","33624","33625","33626","33629","33634","33635","33637","33647","33701","33702","33703","33704","33705","33706","33707","33708","33709","33710","33711","33712","33713","33714","33715","33716","33744","33755","33756","33759","33760","33761","33762","33763","33764","33765","33767","33770","33771","33772","33773","33774","33776","33777","33778","33781","33782","33785","33786","34610","34637","34638","34639","34652","34653","34654","34655","34667","34668","34669","34677","34679","34681","34683","34684","34685","34688","34689","34690","34691","34695","34698"],"states":["FL"]}'
WHERE id = 'branch_tampa';
