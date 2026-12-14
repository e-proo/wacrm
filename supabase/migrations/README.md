# Migration replay for the integrated review

The disposable CI replay starts from the mixed-version SQL chain verified at
`684ee6ce326e7b88311d5f6db4d0e05696842f30`. The pinned CLI actually executes the
short numbered files, including 245–255. They are not reference snapshots.
The CI validator pins the tested files by path and SHA-256, and requires new
files to use a unique 14-digit timestamp and lowercase slug.

The timestamped copies recovered from hosted TEST are preserved byte for byte
in [the hosted ledger reference directory](../../plans/sof-104/hosted-ledger-reference/).
They are not a second replay chain. For example, 155 already creates the two
Pilot tables that 20261111212013 would try to create again. Do not relabel
historical SQL, drop existing objects, or add conditional DDL to mask this overlap.

The SOF-104 SQL remains a review candidate. The Migrations job uses the
repository-pinned CLI to generate its temporary migration after baseline replay.
Only inside its disposable runner, it stages the unchanged bytes in sequence
slot 256, checks incremental upgrade and clean replay, and compares catalogs.
The slot and generated file are review evidence, not a release migration. The SOF-114 integrated job continues to test the pinned
baseline and its own review candidates. Neither job authorizes deployment,
hosted migration repair, or application to TEST or Production.
