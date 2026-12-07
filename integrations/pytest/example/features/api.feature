Feature: Notes API

  Background:
    Given the notes service is running

  @C201
  Scenario: Add a note
    When I add the note "Buy milk"
    Then the service answers 201
    And the notes are "Buy milk"

  @C202
  Scenario Outline: A note needs some text
    When I add the note <text>
    Then the service answers <status>

    Examples:
      | text       | status |
      | ""         | 400    |
      | "   "      | 400    |
      | "Call Alex" | 201   |

  @C203
  Scenario: Delete a note
    Given the note "Water the plants"
    When I delete that note
    Then the service answers 204
    And there are no notes
